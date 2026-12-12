import { Readable } from 'node:stream';
import {
  capitalize,
  ErrorCode,
  ExportConfig,
  extractResourceName,
  extractSchemaProperties,
  isArray,
  isCountField,
  isFunction,
  isPlainObject,
  isString,
  createLogger,
  plural,
  QueryResponse,
  QuerySort,
  ExportError
} from '@appweaver/common';
import { exportConfig } from './export-config';
import { injectModel, injectService } from '@appweaver/core';
import { generateFileName } from '../utils/file-util';
import { toCsv } from '../utils/export-util';
import { projectRecord, recordTemplate } from '../utils/record-util';
import { mapRelationInclusions } from '../resource/utils/relation-util';
import { currentView, runInView } from '../resource/view-scope';

const logger = createLogger('resource');

export type ExportStream = {
  stream: Readable;
  fileName: string;
  mimeType: string;
};

export class ExportService {
  /**
   * Exports data as a CSV stream based on the provided filter and sort parameters.
   * The records are read batch by batch, each following the cursor of the
   * previous one, so the export never counts the records up front. Every
   * record is projected onto the response of the model, or of the view of the
   * call, its relations through their views and without the fields they omit,
   * so the export holds what the `find` route answers.
   *
   * @param {string} modelName - The resource name for which to export data.
   * @param {Object} [filter={}] - The filter conditions to apply when retrieving the data. Default is an empty object.
   * @param {QuerySort} [sort='-createdAt'] - The sorting criteria for the data, given either as a comma-separated
   * field list or as an object of field directions.
   * @return {Promise<ExportStream>} A promise resolving to the export stream object, which includes the readable
   * stream, MIME type, and file name for the CSV.
   */
  public async exportCsv(
    modelName: string,
    filter: any = {},
    sort: QuerySort = '-createdAt'
  ): Promise<ExportStream> {
    const service = injectService(modelName);
    // The batches after the first one are read as the stream is consumed, outside of the call
    const view = currentView(modelName);
    const shape = view
      ? `${capitalize(modelName)}${capitalize(view)}`
      : modelName;

    let exportStream: Readable;
    try {
      const batchSize = exportConfig.BATCH_SIZE;

      // The relations the records are read with, so an empty one is written as the columns of a related record
      const include = mapRelationInclusions(modelName, 'query');
      const mapValues = (items: any[]) =>
        this.mapProperties(
          modelName,
          items.map((item) => projectRecord(shape, item)),
          include
        );
      const readBatch = (cursor?: string | null) =>
        runInView(modelName, view, () =>
          service.query({
            filter,
            size: batchSize,
            sort,
            cursor,
            totalCount: false
          })
        );

      // Read before the stream is handed out, so a failing query becomes an
      // error response instead of a truncated download
      const firstBatch = await readBatch();

      // A generator rather than a `read` callback, which the stream may re-enter
      // while an awaited batch is pending and would then write it twice
      async function* rows(): AsyncGenerator<string> {
        if (exportConfig.CSV_ADD_SEPARATOR_ROW) {
          yield `SEP=${exportConfig.CSV_DELIMITER}\n`;
        }

        let batch: QueryResponse<any> | undefined = firstBatch;
        let addHeaders = exportConfig.CSV_ADD_HEADERS;
        // The columns of the first batch, which every following one is written in
        let columns: string[] | undefined;

        while (batch) {
          let chunk: string | undefined;
          let next: QueryResponse<any> | undefined;

          try {
            if (batch.resultCount > 0) {
              const rows = mapValues(batch.items);
              columns ??= [
                ...new Set(rows.flatMap((row: object) => Object.keys(row)))
              ];
              chunk = toCsv(rows, addHeaders, columns);
              addHeaders = false;
            }

            // A next cursor is returned only while further records match
            next = batch.nextCursor
              ? await readBatch(batch.nextCursor)
              : undefined;
          } catch (e) {
            // End early rather than fail a download already in flight
            logger.error(e, `${modelName} export error`);
            next = undefined;
          }

          if (chunk !== undefined) {
            yield chunk;
          }
          batch = next;
        }
      }

      exportStream = Readable.from(rows(), { objectMode: false });
    } catch (e) {
      throw new ExportError(
        ErrorCode.ExportFailed,
        `${modelName} export failed`,
        { model: modelName },
        { cause: e }
      );
    }

    const fileName = this.generateExportFileName(modelName, 'csv');

    logger.debug({ modelName, filter, fileName }, 'CSV File export');

    return { stream: exportStream, mimeType: 'text/csv', fileName };
  }

  /** @internal */
  private mapProperties(
    resourceName: string,
    items: any[],
    include: Record<string, any>
  ): any[] {
    const properties: any[] = [];

    for (const item of items) {
      const property = this.mapProperty(resourceName, item, include, undefined);
      properties.push(property);
    }

    return properties;
  }

  /** @internal */
  private mapProperty(
    resourceName: string,
    item: any,
    include: Record<string, any>,
    resourceExportConfig?: ExportConfig,
    parentKey: string = ''
  ): any {
    const resourceModel = injectModel(resourceName);
    const readModel = resourceModel.readModel;
    const relationsModel = resourceModel.relationsModel;
    const filesModel = resourceModel.filesModel;
    const fieldsConfig = resourceExportConfig ?? resourceModel.config.export;

    const property: Record<string, unknown> = {};

    for (const key in item) {
      let value = item[key];

      // Read off the properties, since a nullable JSON field is a union the
      // lookup of a single property resolves to no schema
      const modelSchema = extractSchemaProperties(readModel)?.[key];
      const relationSchema = extractSchemaProperties(relationsModel, key);
      const fileSchema = extractSchemaProperties(filesModel, key);
      if (
        !modelSchema &&
        !relationSchema &&
        !fileSchema &&
        !isCountField(key)
      ) {
        // Skip mapping for non-exposed fields.
        continue;
      }

      // The records are read from the database rather than through a response
      // schema, so the fields no response carries are dropped here instead.
      if (
        modelSchema?.['hidden'] === true ||
        resourceModel.config.virtual?.[key]?.output?.type === 'none'
      ) {
        continue;
      }

      let header = parentKey ? `${parentKey}.${key}` : key;

      const isArrayValue = isArray(value);

      const exportField = fieldsConfig?.[key];
      if (exportField) {
        if (exportField.exclude === true) {
          // Skip mapping for excluded fields.
          continue;
        }

        if (isString(exportField.headerName)) {
          header = parentKey
            ? `${parentKey}.${exportField.headerName}`
            : exportField.headerName;
        }

        const mapValue = exportField.mapValue;
        if (mapValue) {
          // A scalar value has no properties to read the configured field name
          // off, so it is resolved against the exported record itself.
          if (isString(mapValue) && !relationSchema && !fileSchema) {
            value = item?.[mapValue];
          } else {
            const mappedValues: string[] = [];

            // Transform value items using mapValue configuration.
            const subItems = isArrayValue ? value : [value];
            for (const subItem of subItems) {
              if (isFunction(mapValue)) {
                try {
                  mappedValues.push(mapValue(subItem));
                } catch (e) {
                  mappedValues.push('');
                  logger.error(e, 'Export value mapping error.');
                }
              } else if (isString(mapValue)) {
                mappedValues.push(subItem?.[mapValue]);
              }
            }

            value = mappedValues.join(',');
          }
        }
      }

      // A geometry is written as its GeoJSON
      if (resourceModel.config.spatial?.[key] && isPlainObject(value)) {
        value = JSON.stringify(value);
      }

      // A relation without a related record is written as the empty columns
      // of one, so every row holds the same columns whatever it relates to
      const relationName = extractResourceName(relationSchema ?? fileSchema);
      const nestedInclude = isPlainObject(include[key]?.include)
        ? include[key].include
        : {};
      if (
        relationName &&
        include[key] &&
        !exportField?.mapValue &&
        (value === null || (isArrayValue && value.length === 0))
      ) {
        const relation = resourceModel.config.relations?.[key];
        const view = relation?.output?.view;
        value = recordTemplate(
          view ? `${relationName}${capitalize(view)}` : relationName,
          nestedInclude,
          relation?.output?.omit
        );
      }

      // Recursively map relation and file fields if the value is a record.
      // A date, a JSON value and an array of plain values are written as a
      // single column below.
      if (
        relationName &&
        (isRecord(value) || (isArray(value) && isRecord(value[0])))
      ) {
        const subItems = isArray(value) ? value : [value];
        for (const subItem of subItems) {
          const mappedItem = this.mapProperty(
            relationName,
            subItem,
            nestedInclude,
            exportField,
            header
          );
          for (const subKey in mappedItem) {
            if (subKey in property) {
              property[subKey] = [property[subKey], mappedItem[subKey]].join(
                exportConfig.CSV_JOIN_DELIMITER
              );
            } else {
              property[subKey] = mappedItem[subKey];
            }
          }
        }
      } else {
        property[header] = value;
      }
    }

    return property;
  }

  /** @internal */
  private generateExportFileName(modelName: string, extension: string): string {
    return generateFileName(
      `${plural(modelName)}.${extension}`,
      '{name}_{year}{month}{day}_{hours}{minutes}{seconds}.{extension}'
    );
  }
}

/** Whether a value is a record of a relation, a plain object, not a date or another instance. */
function isRecord(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

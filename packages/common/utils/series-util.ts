import { ResourceModel, ResourceModelConfig, SeriesModel } from '../types';
import { capitalize } from './string-util';
import { idFieldType } from './resource-util';

/**
 * Checks if a model declares time series fields.
 *
 * @param {ResourceModelConfig} [config] - The model config.
 * @return {boolean} `true` when the model has at least one `series` field.
 */
export function hasSeries(config?: ResourceModelConfig): boolean {
  return Object.keys(config?.series ?? {}).length > 0;
}

/**
 * The name of the table holding the points of a model: the `tableName` of its series options, `<tableName>_series`
 * for a model with a table name, otherwise `<Model>Series`.
 *
 * @param {ResourceModelConfig} config - The model config.
 * @return {string} The table name.
 */
export function seriesTableName(config: ResourceModelConfig): string {
  return (
    config.seriesOptions?.tableName ??
    (config.tableName
      ? `${config.tableName}_series`
      : `${capitalize(config.name)}Series`)
  );
}

/**
 * Describes the series of a model for a time series store.
 *
 * @param {ResourceModel} model - The resource model, with `series` fields.
 * @return {SeriesModel} The series model.
 */
export function seriesModelOf(model: ResourceModel): SeriesModel {
  return {
    name: model.name,
    table: seriesTableName(model.config),
    idType: idFieldType(model.config.id),
    fields: { ...model.config.series },
    options: { ...model.config.seriesOptions }
  };
}

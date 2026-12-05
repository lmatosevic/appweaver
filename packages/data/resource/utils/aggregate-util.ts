import { addDays, addMonths, addYears, parseIsoDate } from './date-util';
import {
  AGGREGATE_INTERVAL_PATTERN,
  AggregateSelect,
  PeriodIncrementFn,
  AggregateValue,
  AuditFields,
  ErrorCode,
  isPlainObject,
  ResourceClient,
  ResourceModel,
  ScalarField,
  setValue,
  ResourceError
} from '@appweaver/common';
import { readModelOf } from '../schemas/view-util';

/** The kind of value an aggregatable field holds. */
export type AggregateFieldType = 'numeric' | 'date';

/**
 * The operations a selection is resolved by: the arguments of a single database aggregation, and the fields read off
 * the earliest and the latest record of the aggregated range.
 */
export type AggregationOperations = {
  /** The Prisma aggregation arguments, keyed by the prefixed operator name */
  aggregate: Record<string, any>;
  /** The fields whose value is read off the earliest record of the range */
  first: string[];
  /** The fields whose value is read off the latest record of the range */
  last: string[];
};

/** The scalar types holding a numeric value, which every operator applies to. */
const NUMERIC_TYPES: ScalarField['type'][] = ['int', 'bigInt', 'float'];

/** The scalar types holding a date value, which cannot be summed or averaged. */
const DATE_TYPES: ScalarField['type'][] = ['dateTime'];

/** The operators resolved by reading a boundary record of the range instead of aggregating it. */
const BOUNDARY_OPERATORS = ['first', 'last'];

/** The Prisma selection counting every record of a range, regardless of the fields it holds. */
const COUNT_ALL_FIELD = '_all';

/** The aggregation operators applicable to a field, per kind of value. */
const OPERATORS: Record<AggregateFieldType, string[]> = {
  numeric: ['count', 'sum', 'avg', 'min', 'max', ...BOUNDARY_OPERATORS],
  date: ['count', 'min', 'max', ...BOUNDARY_OPERATORS]
};

/** A single aggregation period, from its start (inclusive) to its end (exclusive). */
export interface AggregationRange {
  from: Date;
  to: Date;
}

/** The unit of an aggregation interval: seconds, minutes, hours, days, weeks, months or years. */
export type AggregateIntervalUnit = 's' | 'm' | 'h' | 'd' | 'w' | 'mo' | 'y';

/** An aggregation interval: a positive amount of a unit, i.e. `'1d'` or `'15m'`. */
export type AggregateInterval = {
  amount: number;
  unit: AggregateIntervalUnit;
};

const INTERVAL_REGEX = new RegExp(AGGREGATE_INTERVAL_PATTERN);

/** Adds an amount of a unit: the fixed units exactly, the calendar ones in local time, keeping the time of day. */
const ADD_UNIT: Record<AggregateIntervalUnit, PeriodIncrementFn> = {
  s: (date, amount) => new Date(date.getTime() + amount * 1000),
  m: (date, amount) => new Date(date.getTime() + amount * 60_000),
  h: (date, amount) => new Date(date.getTime() + amount * 3_600_000),
  d: addDays,
  w: (date, amount) => addDays(date, amount * 7),
  mo: addMonths,
  y: addYears
};

/**
 * Parses an aggregation interval.
 *
 * @param {string} interval - The interval, a positive integer followed by its unit: `s`, `m`, `h`, `d`, `w`, `mo` or
 * `y` (i.e. `'1d'`, `'15m'`, `'3mo'`).
 * @param {string} model - The name of the aggregated model.
 * @return {AggregateInterval} The amount and the unit.
 * @throws {ResourceError} `RESOURCE_INVALID_AGGREGATE` for an interval of another form.
 */
export function parseAggregateInterval(
  interval: string,
  model: string
): AggregateInterval {
  const match = INTERVAL_REGEX.exec(interval);
  if (!match) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidAggregate,
      `Invalid aggregate interval '${interval}', expected an amount and a unit of s, m, h, d, w, mo or y (i.e. '1d')`,
      { model }
    );
  }
  return {
    amount: Number(interval.slice(0, -match[1].length)),
    unit: match[1] as AggregateIntervalUnit
  };
}

/**
 * Truncates a date to the start of the unit of an interval holding it, in local time (a week to its day), so the
 * periods of a range derived from the records start at a round date.
 *
 * @param {Date} date - The date.
 * @param {AggregateIntervalUnit} unit - The unit.
 * @return {Date} The start of the unit.
 */
export function truncateToUnit(date: Date, unit: AggregateIntervalUnit): Date {
  const result = new Date(date.getTime());
  result.setMilliseconds(0);
  if (unit === 's') {
    return result;
  }
  result.setSeconds(0);
  if (unit === 'm') {
    return result;
  }
  result.setMinutes(0);
  if (unit === 'h') {
    return result;
  }
  result.setHours(0);
  if (unit === 'mo') {
    result.setDate(1);
  } else if (unit === 'y') {
    result.setMonth(0, 1);
  }
  return result;
}

/**
 * Splits a range into the periods of an interval, the first starting at the start of the range and the last one
 * ending at its end.
 *
 * @param {Date} from - The start of the range, inclusive.
 * @param {Date} to - The end of the range, exclusive.
 * @param {AggregateInterval} interval - The interval of the periods.
 * @param {number} maxPeriods - The most periods allowed.
 * @param {string} model - The name of the aggregated model.
 * @return {AggregationRange[]} The periods.
 * @throws {ResourceError} `RESOURCE_INVALID_AGGREGATE` when the range holds more periods than allowed.
 */
export function buildAggregationPeriods(
  from: Date,
  to: Date,
  interval: AggregateInterval,
  maxPeriods: number,
  model: string
): AggregationRange[] {
  const add = ADD_UNIT[interval.unit];
  const ranges: AggregationRange[] = [];
  for (let index = 0, start = from; start < to; index++) {
    if (ranges.length === maxPeriods) {
      throw new ResourceError(
        ErrorCode.ResourceInvalidAggregate,
        `The aggregate range holds more than ${maxPeriods} periods of ${interval.amount}${interval.unit} ` +
          '(resource.aggregateMaxPeriods): use a longer interval or a shorter range',
        { model }
      );
    }
    // From the start of the range, so a month keeps its day where a shorter month clamped it
    const next = add(from, (index + 1) * interval.amount);
    const end = next < to ? next : to;
    ranges.push({ from: start, to: end });
    start = end;
  }
  return ranges;
}

/**
 * Parses an ISO date of an aggregate range.
 *
 * @param {string} value - The ISO date string.
 * @param {string} name - The name of the option, for the error.
 * @param {string} model - The name of the aggregated model.
 * @return {Date} The date.
 * @throws {ResourceError} `RESOURCE_INVALID_AGGREGATE` for an invalid date.
 */
export function parseAggregateDate(
  value: string,
  name: string,
  model: string
): Date {
  const date = parseIsoDate(value);
  if (Number.isNaN(date.getTime())) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidAggregate,
      `Invalid aggregate ${name} date '${value}'`,
      { model }
    );
  }
  return date;
}

/**
 * Maps an aggregation selection to the operations that resolve it, splitting the operators the database aggregates in
 * a single query from the `first` and `last` operators, which read the boundary records of the range instead. Every
 * field is validated against the model it is aggregated on, and every operator against the kind of value its field
 * holds, since only the numeric fields can be summed and averaged.
 *
 * @param {AggregateSelect<Object>} select - The operations to perform per field, with the operators of a field nested
 * inside it. The operators set to false are left out.
 * @param {string} resourceName - The name of the model the selection is aggregated on.
 * @param {string} [view] - The view the model is read through, whose readable fields alone can be aggregated.
 * @return {AggregationOperations} The Prisma aggregation arguments, keyed by the prefixed operator name with the
 * selected fields nested inside, together with the fields read off the earliest and the latest record of the range.
 * The arguments always count the records of the range when a boundary field was selected, so the boundary queries can
 * be skipped for the empty ranges.
 * @throws {ResourceError} `RESOURCE_INVALID_AGGREGATE` if the selection is not an object, selects no operation at all, names a field the model
 * cannot aggregate, or applies an operator the kind of value of its field does not support.
 */
export function mapAggregationSelect<T>(
  select: AggregateSelect<T>,
  resourceName: string,
  view?: string
): AggregationOperations {
  if (!isPlainObject(select)) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidAggregate,
      `${resourceName} aggregate select must be an object of fields to aggregate`,
      { model: resourceName }
    );
  }

  const model = readModelOf(resourceName, view);
  const fieldTypes = new Map<string, AggregateFieldType>(
    aggregateFields(model)
  );

  const operations: AggregationOperations = {
    aggregate: {},
    first: [],
    last: []
  };

  for (const [field, operators] of Object.entries(select)) {
    const fieldType = fieldTypes.get(field);
    if (!fieldType) {
      throw new ResourceError(
        ErrorCode.ResourceInvalidAggregate,
        `Cannot aggregate the '${field}' field, it is not a numeric or date field of the ${model.name} model`,
        { model: model.name, field }
      );
    }

    if (!isPlainObject(operators)) {
      throw new ResourceError(
        ErrorCode.ResourceInvalidAggregate,
        `Cannot aggregate the '${field}' field, its value must be an object of aggregation operators`,
        { model: model.name, field }
      );
    }

    for (const [operator, enabled] of Object.entries(operators)) {
      if (!OPERATORS[fieldType].includes(operator)) {
        throw new ResourceError(
          ErrorCode.ResourceInvalidAggregate,
          `Cannot apply the '${operator}' operator to the ${fieldType} field '${field}', ` +
            `expected one of: ${OPERATORS[fieldType].join(', ')}`,
          { model: model.name, field, operator }
        );
      }

      if (!enabled) {
        continue;
      }

      if (isBoundaryOperator(operator)) {
        operations[operator].push(field);
      } else {
        setValue(operations.aggregate, `_${operator}.${field}`, true);
      }
    }
  }

  const hasBoundary = operations.first.length + operations.last.length > 0;

  if (Object.keys(operations.aggregate).length === 0 && !hasBoundary) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidAggregate,
      `${resourceName} aggregate requires at least one field with a selected aggregation operator`,
      { model: resourceName }
    );
  }

  // The record count of a range decides whether its boundary records have to be
  // read at all, and it is also the only aggregation left to perform when the
  // selection holds nothing but the boundary operators
  if (hasBoundary) {
    setValue(operations.aggregate, `_count.${COUNT_ALL_FIELD}`, true);
  }

  return operations;
}

/**
 * Maps a Prisma aggregation result back to the response format by swapping the operator and field nesting, so a
 * `{ _count: { views: 3 } }` result becomes the `{ views: { count: 3 } }` response value. The boundary record values
 * are mapped the same way when they are merged into the result under their own `_first` and `_last` keys.
 *
 * @param {Object} result - The Prisma aggregation result, keyed by the prefixed operator name with the aggregated
 * fields nested inside.
 * @return {AggregateValue<Object>} The aggregated values keyed by field name, with the operator results nested inside.
 * The record count of the range is left out, since it counts no field of its own.
 */
export function mapAggregationResult<T>(
  result: Record<string, Record<string, any>>
): AggregateValue<T> {
  const aggregationMap = {};

  for (const operator in result) {
    const fields = result[operator];

    for (const field in fields) {
      if (field === COUNT_ALL_FIELD) {
        continue;
      }

      setValue(
        aggregationMap,
        `${field}.${operator.substring(1)}`,
        fields[field]
      );
    }
  }

  return aggregationMap;
}

/**
 * Reads the `first` and `last` values of an aggregated range off its boundary records. The earliest and the latest
 * record of the range are looked up by the same date field the range is sliced by, with the record id breaking the
 * ties, and only the selected fields are read off them. The values of an empty range are resolved to null without
 * querying for them, so a range the aggregation already counted as empty costs nothing.
 *
 * @param {ResourceClient} client - The model client the boundary records are read with, which is the transaction
 * client of the aggregation.
 * @param {Object} where - The database query of the aggregated range, applied unchanged to the boundary lookups.
 * @param {string} dateField - The date field the range is sliced by, which the boundary records are ordered by.
 * @param {AggregationOperations} operations - The operations holding the fields to read off each boundary record.
 * @param {number} [recordCount] - The number of records in the range, used to skip the lookups of an empty range. When
 * omitted, the lookups are always performed.
 * @return {Promise<Object>} The boundary values keyed by the prefixed operator name (`_first` and `_last`) with the
 * read fields nested inside, ready to be merged into the aggregation result of the range. Empty when no boundary field
 * was selected.
 */
export async function readAggregationBoundaries(
  client: ResourceClient,
  where: any,
  dateField: string,
  operations: AggregationOperations,
  recordCount?: number
): Promise<Record<string, any>> {
  const boundaries: Record<string, any> = {};

  const readBoundary = async (
    operator: 'first' | 'last',
    direction: 'asc' | 'desc'
  ) => {
    const fields = operations[operator];
    if (fields.length === 0) {
      return;
    }

    // An empty range holds no record to read the values off, and its fields are
    // resolved to null the same way the database aggregations resolve theirs
    const record =
      recordCount === 0
        ? undefined
        : await client.findFirst({
            where,
            // The id breaks the ties of the records sharing the same date, so
            // the boundary of a range stays the same across identical requests
            orderBy: [{ [dateField]: direction }, { id: direction }],
            select: Object.fromEntries(fields.map((field) => [field, true]))
          });

    boundaries[`_${operator}`] = Object.fromEntries(
      fields.map((field) => [field, record?.[field] ?? null])
    );
  };

  await Promise.all([
    readBoundary('first', 'asc'),
    readBoundary('last', 'desc')
  ]);

  return boundaries;
}

/**
 * Reads the record count a Prisma aggregation result holds for its range, as counted by the `_all` selection that
 * {@link mapAggregationSelect} adds whenever a boundary field is selected.
 *
 * @param {Object} result - The Prisma aggregation result to read the count off.
 * @return {number|undefined} The number of records in the range, or undefined when the result does not count them.
 */
export function aggregationRecordCount(
  result: Record<string, any>
): number | undefined {
  return isPlainObject(result?._count)
    ? result._count[COUNT_ALL_FIELD]
    : undefined;
}

/** Determines whether an operator reads a boundary record instead of aggregating the range. */
function isBoundaryOperator(operator: string): operator is 'first' | 'last' {
  return BOUNDARY_OPERATORS.includes(operator);
}

/**
 * Validates the date field the aggregated range is applied on against the model it is aggregated on.
 *
 * @param {string} dateField - The name of the date field to validate.
 * @param {string} resourceName - The name of the model the range is applied on.
 * @param {string} [view] - The view the model is read through, whose readable date fields alone can be ranged over.
 * @return {string} The validated date field name.
 * @throws {ResourceError} `RESOURCE_INVALID_AGGREGATE` if the model has no date field under that name.
 */
export function checkAggregationDateField(
  dateField: string,
  resourceName: string,
  view?: string
): string {
  const model = readModelOf(resourceName, view);

  const dateFields = aggregateFields(model)
    .filter(([, type]) => type === 'date')
    .map(([field]) => field);

  if (!dateFields.includes(dateField)) {
    throw new ResourceError(
      ErrorCode.ResourceInvalidAggregate,
      `Cannot aggregate over the '${dateField}' field, it is not a date field of the ${model.name} model` +
        (dateFields.length > 0
          ? `, expected one of: ${dateFields.join(', ')}`
          : ''),
      { model: model.name, field: dateField }
    );
  }

  return dateField;
}

/**
 * Lists the aggregatable fields of a resource model together with the kind of value they hold. The id is aggregatable
 * when it is numeric, the audit fields follow the audit configuration of the model, and the scalars are aggregatable
 * when they hold a single numeric or date value and are not hidden. The virtual fields are never aggregatable, since
 * they have no column of their own.
 *
 * @param {ResourceModel} model - The resource model whose fields are listed.
 * @return {Array} The name and kind (`numeric` or `date`) of every aggregatable field, in the order the model declares
 * them.
 */
export function aggregateFields(
  model: ResourceModel
): [field: string, type: AggregateFieldType][] {
  const fields: [string, AggregateFieldType][] = [];

  if ((model.config.id?.type ?? 'int') !== 'string') {
    fields.push(['id', 'numeric']);
  }

  const auditFields: AuditFields = {
    updatedAt: true,
    createdAt: true,
    createdById: true,
    ...(model.config.audit ?? {})
  };
  for (const [fieldName, included] of Object.entries(auditFields)) {
    if (included) {
      fields.push([
        fieldName,
        fieldName === 'createdById' ? 'numeric' : 'date'
      ]);
    }
  }

  for (const [fieldName, scalar] of Object.entries(
    model.config.scalars ?? {}
  )) {
    if (scalar.hidden || scalar.array) {
      continue;
    }
    if (NUMERIC_TYPES.includes(scalar.type)) {
      fields.push([fieldName, 'numeric']);
    } else if (DATE_TYPES.includes(scalar.type)) {
      fields.push([fieldName, 'date']);
    }
  }

  return fields;
}

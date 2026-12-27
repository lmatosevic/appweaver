import { Static, Type } from 'typebox';

const Bytes = (description: string) =>
  Type.Integer({ description: `${description}, in bytes`, example: 104857600 });

const Ratio = (description: string) =>
  Type.Number({ description: `${description}, from 0 to 1`, example: 0.12 });

const Milliseconds = (description: string) =>
  Type.Number({ description: `${description}, in milliseconds`, example: 1.5 });

/** The usage of the filesystem of a path. */
export const DiskMetricsSchema = Type.Object({
  path: Type.String({ description: 'The path', example: '/app' }),
  total: Bytes('The size of its filesystem'),
  free: Bytes('The space the process may still write'),
  used: Bytes('The space in use')
});

/** A sample of the system metrics of an instance. */
export const SystemMetricsSchema = Type.Object({
  timestamp: Type.String({
    format: 'date-time',
    description: 'When the sample was taken',
    example: '2026-03-24T16:35:09.521Z'
  }),
  instance: Type.Object({
    id: Type.String({
      description:
        'The ID of the instance, the key of its `health.metrics` stream',
      example: 'api-7d9f-1'
    }),
    hostname: Type.String({ example: 'api-7d9f' }),
    pid: Type.Integer({ example: 1 }),
    uptime: Type.Number({
      description: 'The seconds the process runs for',
      example: 3600.5
    }),
    nodeVersion: Type.String({ example: 'v24.7.0' })
  }),
  cpu: Type.Object({
    cores: Type.Integer({
      description: 'The cores the process may use',
      example: 4
    }),
    process: Ratio(
      'The share of those cores the process used since the previous sample'
    ),
    system: Ratio(
      'The share of the cores of the host in use since the previous sample'
    ),
    loadAverage: Type.Array(Type.Number(), {
      description:
        'The load average of the host over 1, 5 and 15 minutes, zeros on Windows',
      example: [0.5, 0.4, 0.3]
    })
  }),
  memory: Type.Object({
    rss: Bytes('The memory the process holds'),
    heapUsed: Bytes('The V8 heap in use'),
    heapTotal: Bytes('The V8 heap allocated'),
    heapLimit: Bytes('The size the V8 heap may grow to'),
    external: Bytes('The memory of the objects V8 manages outside its heap'),
    arrayBuffers: Bytes('The memory of the buffers'),
    limit: Bytes(
      'The memory the process may use: the limit of its container, or the memory of the host'
    ),
    available: Bytes('The memory the process may still allocate'),
    systemTotal: Bytes('The memory of the host'),
    systemFree: Bytes('The free memory of the host')
  }),
  eventLoop: Type.Object({
    utilization: Ratio(
      'The share of the time the event loop was busy since the previous sample'
    ),
    delay: Type.Object({
      mean: Milliseconds('The mean delay of the event loop'),
      p50: Milliseconds('Its median'),
      p99: Milliseconds('Its 99th percentile'),
      max: Milliseconds('Its maximum')
    })
  }),
  disks: Type.Array(DiskMetricsSchema, {
    description: 'The filesystems of `healthCheck.metrics.diskPaths`'
  }),
  sources: Type.Record(
    Type.String(),
    Type.Record(
      Type.String(),
      Type.Union([Type.Number(), Type.String(), Type.Boolean(), Type.Null()])
    ),
    {
      description:
        'The sections of the modules and of the application, by their names',
      example: { realtime: { connections: 12 } }
    }
  )
});

/** The usage of the filesystem of a path, in bytes. */
export type DiskMetrics = Static<typeof DiskMetricsSchema>;

/** A sample of the system metrics of an instance. */
export type SystemMetrics = Static<typeof SystemMetricsSchema>;

/** The values a metrics source reports: numbers, beside the texts and flags describing them. */
export type MetricsValues = Record<string, number | string | boolean | null>;

export type MetricsSourceConfig = {
  /** The name of the section of the source in the system metrics. Default: its class name, uncapitalized. */
  name?: string;
  /** The milliseconds between two collections of the source, for values costing a query. Default: every sample. */
  interval?: number;
};

export interface IMetricsSource {
  /**
   * Collects the current values of the source, a section of the system metrics.
   *
   * @return {MetricsValues | Promise<MetricsValues>} The values, by their names.
   */
  collectMetrics(): MetricsValues | Promise<MetricsValues>;

  /**
   * Returns the name of the section of the source and how often it is collected. This method implementation is
   * optional.
   *
   * @return {MetricsSourceConfig} The config of the source.
   */
  metricsSourceConfig?(): MetricsSourceConfig;
}

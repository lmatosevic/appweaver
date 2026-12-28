/**
 * The read restriction matching no record. A policy receives a null user for an
 * anonymous request only: the application's own calls skip the policies.
 */
export const noRecords = { id: { in: [] as never[] } };

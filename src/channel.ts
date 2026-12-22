export type Probe = string;
export type Ask = (names: Probe[]) => Promise<Record<string, unknown>>;

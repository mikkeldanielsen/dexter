export type ApiParams = Record<string, string | number | string[] | undefined>;

export interface ApiResponse {
  data: Record<string, unknown>;
  url: string;
}

export type DbPrimitive = string | number | bigint | Uint8Array | null;
export type DbRow = Record<string, unknown>;

export interface DbRunResult {
  changes: number;
  lastInsertRowid?: number | bigint;
}

export interface DbStatement {
  get<T = DbRow>(...params: DbPrimitive[]): T | undefined;
  all<T = DbRow>(...params: DbPrimitive[]): T[];
  run(...params: DbPrimitive[]): DbRunResult;
}

export interface DbAdapter {
  readonly engine: 'sqlite' | 'postgres';
  readonly location: string;
  isReadOnly?(): boolean;
  exec(sql: string): void;
  prepare(sql: string): DbStatement;
  query<T = DbRow>(sql: string, params?: DbPrimitive[]): T[];
  get<T = DbRow>(sql: string, params?: DbPrimitive[]): T | undefined;
  run(sql: string, params?: DbPrimitive[]): DbRunResult;
  transaction<T>(fn: () => T): T;
  close(): void;
}

export interface MigrationDefinition {
  version: number;
  name: string;
  up(db: DbAdapter): void;
}

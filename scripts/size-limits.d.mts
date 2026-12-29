export interface BudgetProposal {
  name: string;
  currentLimit: number;
  size: number;
  proposedLimit: number;
  overLimit: boolean;
}

export interface LimitChange {
  name: string;
  previous: string;
  limit: string;
  line: number;
  before: string;
  after: string;
  start: number;
  end: number;
}

export declare function measureBudgets(
  root: string,
  command: string,
): {
  config: string;
  source: string;
  proposals: BudgetProposal[];
  overLimit: boolean;
  rewritten: ReturnType<typeof rewriteLimits>;
};
export declare function roundLimit(size: number): number;
export declare function proposeBudgets(measurements: unknown): BudgetProposal[];
export declare function parseLimit(value: string): {
  bytes: number;
  digits: number;
  separator: string;
  unit: string;
  multiplier: number;
};
export declare function rewriteLimits(
  source: string,
  proposals: readonly BudgetProposal[],
): { source: string; changes: LimitChange[] };

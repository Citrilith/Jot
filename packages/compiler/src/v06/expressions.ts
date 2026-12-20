import { type Expr, type Scope, evaluate as run, parseExpr as parse } from '../v05/expr'

export type { Expr, Scope } from '../v05/expr'
export { graphemeLength } from '../v05/expr'

export const parseExpr = (source: string) => parse(source, '0.6')
export const evaluate = (expression: Expr, scope: Scope) => run(expression, scope, '0.6')

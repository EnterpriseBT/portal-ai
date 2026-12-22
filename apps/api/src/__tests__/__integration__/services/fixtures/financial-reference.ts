/**
 * #1370: spreadsheet reference values for the platform financial functions.
 *
 * `places` is how many decimal places the reference is known to. Values to 2
 * to 9 places are the spreadsheet vendor's published worked examples; values
 * to 10 places come from the `financial` package (numpy-financial's formulas,
 * the same ones the retired Financial tools used), with its NPV shifted one
 * period to the spreadsheet's convention.
 */
export interface FinancialReference {
  sql: string;
  expected: number;
  places: number;
}

export const FINANCIAL_REFERENCES: readonly FinancialReference[] = [
  // Loans. Cash paid out is negative.
  { sql: "pmt(0.08/12, 10, 10000)", expected: -1037.0320893591636, places: 10 },
  { sql: "pmt(0.005, 360, 200000)", expected: -1199.1010503055138, places: 10 },
  {
    sql: "pmt(0.06/12, 18*12, 0, 50000)",
    expected: -129.0811608679954,
    places: 10,
  },
  { sql: "pmt(0, 10, 1000)", expected: -100, places: 10 },
  { sql: "pv(0.08/12, 12*20, 500)", expected: -59777.14585118777, places: 10 },
  { sql: "pv(0.05, 10, -1000)", expected: 7721.734929184819, places: 10 },
  { sql: "fv(0.005, 120, -200, 0)", expected: 32775.8693612916, places: 10 },
  { sql: "fv(0.06/12, 10, -200, -500, 1)", expected: 2581.4, places: 2 },
  { sql: "fv(0.11/12, 35, -2000, 0, 1)", expected: 82846.25, places: 2 },
  {
    sql: "ipmt(0.1/12, 1, 3*12, 8000)",
    expected: -66.66666666666667,
    places: 10,
  },
  { sql: "ipmt(0.1, 3, 3, 8000)", expected: -292.4471299093658, places: 10 },
  {
    sql: "ppmt(0.1/12, 1, 2*12, 2000)",
    expected: -75.62318600836664,
    places: 10,
  },
  {
    sql: "ppmt(0.08, 10, 10, 200000)",
    expected: -27598.053462421365,
    places: 9,
  },
  {
    sql: "cumipmt(0.09/12, 30*12, 125000, 13, 24, 0)",
    expected: -11135.23213,
    places: 5,
  },
  {
    sql: "cumipmt(0.09/12, 30*12, 125000, 1, 1, 0)",
    expected: -937.5,
    places: 5,
  },
  {
    sql: "cumprinc(0.09/12, 30*12, 125000, 13, 24, 0)",
    expected: -934.1071234,
    places: 7,
  },
  {
    sql: "cumprinc(0.09/12, 30*12, 125000, 1, 1, 0)",
    expected: -68.27827118,
    places: 8,
  },

  // Depreciation.
  { sql: "sln(30000, 7500, 10)", expected: 2250, places: 10 },
  { sql: "db(1000000, 100000, 6, 1, 7)", expected: 186083.33, places: 2 },
  { sql: "db(1000000, 100000, 6, 2, 7)", expected: 259639.42, places: 2 },
  { sql: "db(1000000, 100000, 6, 3, 7)", expected: 176814.44, places: 2 },
  { sql: "db(1000000, 100000, 6, 4, 7)", expected: 120410.64, places: 2 },
  { sql: "db(1000000, 100000, 6, 5, 7)", expected: 81999.64, places: 2 },
  { sql: "db(1000000, 100000, 6, 6, 7)", expected: 55841.76, places: 2 },
  { sql: "db(1000000, 100000, 6, 7, 7)", expected: 15845.1, places: 2 },
  { sql: "ddb(2400, 300, 10*365, 1)", expected: 1.32, places: 2 },
  { sql: "ddb(2400, 300, 10*12, 1, 2)", expected: 40, places: 2 },
  { sql: "ddb(2400, 300, 10, 1, 2)", expected: 480, places: 10 },
  { sql: "ddb(2400, 300, 10, 2, 1.5)", expected: 306, places: 10 },
  { sql: "ddb(2400, 300, 10, 10)", expected: 22.12, places: 2 },

  // Cash flows. NPV discounts its first value one period.
  {
    sql: "npv(0.1, ARRAY[-10000, 3000, 4200, 6800])",
    expected: 1188.4434123352207,
    places: 9,
  },
  {
    sql: "npv(0.08, ARRAY[8000, 9200, 10000, 12000, 14500]) - 40000",
    expected: 1922.06,
    places: 2,
  },
  {
    sql: "irr(ARRAY[-70000, 12000, 15000, 18000, 21000, 26000])",
    expected: 0.08663094803625217,
    places: 6,
  },
  {
    sql: "irr(ARRAY[-70000, 12000, 15000, 18000, 21000])",
    expected: -0.02124485,
    places: 6,
  },
  {
    sql: "irr(ARRAY[-70000, 12000, 15000], -0.1)",
    expected: -0.44350694133474067,
    places: 6,
  },
  {
    sql: "xnpv(0.09, ARRAY[-10000, 2750, 4250, 3250, 2750], ARRAY[DATE '2008-01-01', DATE '2008-03-01', DATE '2008-10-30', DATE '2009-02-15', DATE '2009-04-01'])",
    expected: 2086.65,
    places: 2,
  },
  {
    sql: "xirr(ARRAY[-10000, 2750, 4250, 3250, 2750], ARRAY[DATE '2008-01-01', DATE '2008-03-01', DATE '2008-10-30', DATE '2009-02-15', DATE '2009-04-01'])",
    expected: 0.373362535,
    places: 6,
  },

  // Bonds.
  {
    sql: "price(DATE '2008-02-15', DATE '2017-11-15', 0.0575, 0.065, 100, 2, 0)",
    expected: 94.63436,
    places: 5,
  },
  {
    sql: "yield(DATE '2008-02-15', DATE '2016-11-15', 0.0575, 95.04287, 100, 2, 0)",
    expected: 0.065,
    places: 6,
  },
  {
    sql: "duration(DATE '2018-07-01', DATE '2048-01-01', 0.08, 0.09, 2, 1)",
    expected: 10.9191453,
    places: 6,
  },
];

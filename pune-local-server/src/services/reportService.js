const { sql, getPool } = require('../config/mssqlPool');

// Fixed, pre-vetted SQL fragments for STB_StockBalForDateBilling.
// These are NOT derived from user input: the stored procedure splices
// @QtyIn/@QtyOut/@Sales directly into dynamic SQL internally, so letting
// callers control them would be a SQL-injection vector.
const QTY_IN_SHORTNAMES = "'PU','CP'";
const QTY_OUT_SHORTNAMES = "''";
const SALES_COLUMNS =
  ', SUM(OpeningQty) AS OpeningQty,SUM(QtyIn) AS QtyIn , SUM(QtyOut) AS QtyOut , ' +
  '(SUM(OpeningQty) + SUM(QtyIn) - SUM(QtyOut)) AS ClosingQty';

const toNum = (v) => Number(v) || 0;

// Keep an item if ANY of opening / in / out / closing is non-zero — positive or
// negative. Drop it only when all four are exactly 0 (no activity at all).
// (The old check summed the four and required > 0, which wrongly dropped
// items like opening 0, in 0, out 0, closing -8: negative stock that matters.)
const hasActivity = (row) =>
  [row.OpeningQty, row.QtyIn, row.QtyOut, row.ClosingQty].some((v) => toNum(v) !== 0);

const getStockBalance = async ({ store, fromDate, toDate, shelfID, reportFor, dateMode = 'Y' }) => {
  const pool = await getPool(store);

  const result = await pool
    .request()
    .input('Date', sql.Char(1), dateMode)
    .input('FromDate', sql.DateTime, new Date(fromDate))
    .input('ToDate', sql.DateTime, new Date(toDate))
    .input('QtyIn', sql.VarChar(50), QTY_IN_SHORTNAMES)
    .input('QtyOut', sql.VarChar(50), QTY_OUT_SHORTNAMES)
    .input('Sales', sql.VarChar(sql.MAX), SALES_COLUMNS)
    .input('ShelfID', sql.VarChar(50), shelfID)
    .input('ReportFor', sql.Char(1), reportFor)
    .execute('STB_StockBalForDateBilling');

  return result.recordset.filter(hasActivity);
};

module.exports = { getStockBalance };

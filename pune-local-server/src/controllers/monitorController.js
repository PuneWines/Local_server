const catchAsync = require('../utils/catchAsync');
const ApiResponse = require('../utils/ApiResponse');
const ApiError = require('../utils/ApiError');
const monitorService = require('../services/monitorService');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RESYNC_DATES = 62;

const overview = catchAsync(async (req, res) => {
  const days = Math.min(Math.max(Number(req.query.days) || 15, 1), 90);
  res.json(new ApiResponse(200, await monitorService.getOverview(days)));
});

const sourceHealth = catchAsync(async (req, res) => {
  res.json(new ApiResponse(200, await monitorService.getSourceHealth()));
});

const compare = catchAsync(async (req, res, next) => {
  const { store, date } = req.query;
  if (!monitorService.findStore(store)) return next(new ApiError(400, `Unknown store "${store}"`));
  if (!DATE_RE.test(date || '')) return next(new ApiError(400, 'date must be YYYY-MM-DD'));
  res.json(new ApiResponse(200, await monitorService.compare(store, date)));
});

const resync = catchAsync(async (req, res, next) => {
  const { store, dates } = req.body || {};
  if (!monitorService.findStore(store)) return next(new ApiError(400, `Unknown store "${store}"`));
  if (!Array.isArray(dates) || !dates.length || dates.length > MAX_RESYNC_DATES || !dates.every((d) => DATE_RE.test(d))) {
    return next(new ApiError(400, `dates must be a list of 1–${MAX_RESYNC_DATES} YYYY-MM-DD values`));
  }
  const result = await monitorService.startResync(store, [...new Set(dates)].sort());
  if (result.conflict) return next(new ApiError(409, result.message));
  res.status(202).json(new ApiResponse(202, result.job, 'Re-sync started'));
});

const job = catchAsync(async (req, res, next) => {
  const found = monitorService.getJob(req.params.id);
  if (!found) return next(new ApiError(404, 'Job not found (the server may have restarted)'));
  res.json(new ApiResponse(200, found));
});

const schedulerStatus = catchAsync(async (req, res) => {
  res.json(new ApiResponse(200, require('../services/scheduler').getStatus()));
});

const jobs = catchAsync(async (req, res) => {
  res.json(new ApiResponse(200, monitorService.listJobs()));
});

module.exports = {
  overview, sourceHealth, compare, resync, job, jobs, schedulerStatus,
};

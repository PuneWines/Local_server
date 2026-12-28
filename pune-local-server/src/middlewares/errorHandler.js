const { env } = require('../config/env');
const logger = require('../config/logger');
const ApiError = require('../utils/ApiError');

const handleSequelizeUniqueConstraintError = (err) => {
  const field = err.errors?.[0]?.path || 'field';
  return new ApiError(400, `Duplicate value for field "${field}". Please use another value.`);
};

const handleSequelizeValidationError = (err) => {
  const messages = err.errors.map((el) => el.message);
  return new ApiError(400, `Invalid input data. ${messages.join('. ')}`);
};

const handleSequelizeDatabaseError = (err) => new ApiError(400, `Database error: ${err.message}`);

const handleJWTError = () => new ApiError(401, 'Invalid token. Please log in again.');

const handleJWTExpiredError = () => new ApiError(401, 'Your token has expired. Please log in again.');

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let error = { ...err, message: err.message, stack: err.stack };
  error.statusCode = err.statusCode || 500;

  if (err.name === 'SequelizeUniqueConstraintError') error = handleSequelizeUniqueConstraintError(err);
  if (err.name === 'SequelizeValidationError') error = handleSequelizeValidationError(err);
  if (err.name === 'SequelizeDatabaseError') error = handleSequelizeDatabaseError(err);
  if (err.name === 'JsonWebTokenError') error = handleJWTError();
  if (err.name === 'TokenExpiredError') error = handleJWTExpiredError();

  const statusCode = error.statusCode || 500;
  const isOperational = error.isOperational !== undefined ? error.isOperational : false;

  if (!isOperational) {
    logger.error(err.stack || err.message);
  } else {
    logger.warn(error.message);
  }

  res.status(statusCode).json({
    success: false,
    message: error.message || 'Internal Server Error',
    ...(env === 'development' && { stack: err.stack }),
  });
};

module.exports = errorHandler;

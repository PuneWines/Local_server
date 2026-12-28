const ApiError = require('../utils/ApiError');

const validateQuery = (schema) => (req, res, next) => {
  const { error, value } = schema.validate(req.query, { abortEarly: false });
  if (error) {
    const message = error.details.map((d) => d.message).join(', ');
    return next(new ApiError(400, message));
  }
  req.query = value;
  next();
};

module.exports = validateQuery;

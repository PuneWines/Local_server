const User = require('../models/User');
const ApiError = require('../utils/ApiError');
const ApiResponse = require('../utils/ApiResponse');
const catchAsync = require('../utils/catchAsync');

const getAllUsers = catchAsync(async (req, res) => {
  const users = await User.findAll();
  res.status(200).json(new ApiResponse(200, { users, count: users.length }, 'Users fetched successfully'));
});

const getUserById = catchAsync(async (req, res, next) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    return next(new ApiError(404, 'User not found'));
  }
  res.status(200).json(new ApiResponse(200, { user }, 'User fetched successfully'));
});

const updateUser = catchAsync(async (req, res, next) => {
  const { name, email, role } = req.body;
  const user = await User.findByPk(req.params.id);
  if (!user) {
    return next(new ApiError(404, 'User not found'));
  }
  await user.update({ name, email, role });
  res.status(200).json(new ApiResponse(200, { user }, 'User updated successfully'));
});

const deleteUser = catchAsync(async (req, res, next) => {
  const user = await User.findByPk(req.params.id);
  if (!user) {
    return next(new ApiError(404, 'User not found'));
  }
  await user.destroy();
  res.status(200).json(new ApiResponse(200, null, 'User deleted successfully'));
});

module.exports = { getAllUsers, getUserById, updateUser, deleteUser };

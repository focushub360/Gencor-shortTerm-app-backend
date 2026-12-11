import mongoose from 'mongoose';
import { defects, shifts } from './report-fields.js';

const { Schema, model } = mongoose;
const quantity = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
export const User = model('User', new Schema({
  email: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  employeeCode: { type: String, trim: true, maxlength: 64, unique: true, sparse: true },
  passwordHash: { type: String, required: true, select: false },
  role: { type: String, enum: ['admin', 'employee'], required: true },
}));
export const Master = model('Master', new Schema({
  _id: String,
  options: [{ _id: false, name: { type: String, required: true }, qr: String }],
}));
const reportSchema = new Schema({
  submissionId: { type: String, required: true, unique: true },
  employeeId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  requestId: { type: String, required: true },
  startedAt: Date,
  employeeEmail: String,
  employeeName: String,
  inspectorName: { type: String, required: true },
  shift: { type: String, enum: shifts, required: true },
  rejectionArea: { type: String, required: true },
  productionArea: { type: String, required: true },
  partName: { type: String, required: true },
  producedQuantity: quantity,
  defects: new Schema(Object.fromEntries(defects.map(([key]) => [key, { ...quantity, default: 0 }])), { _id: false }),
  totalRejectionQuantity: { ...quantity, default: 0 },
}, { timestamps: { createdAt: 'submittedAt', updatedAt: 'updatedAt' } });
reportSchema.pre('validate', function () {
  this.totalRejectionQuantity = defects.reduce((sum, [key]) => sum + (this.defects?.[key] ?? 0), 0);
});
reportSchema.index({ employeeId: 1, requestId: 1 }, { unique: true });
reportSchema.index({ employeeId: 1, submittedAt: -1, _id: -1 });
reportSchema.index({ submittedAt: -1, _id: -1 });
export const Report = model('RejectionReport', reportSchema);

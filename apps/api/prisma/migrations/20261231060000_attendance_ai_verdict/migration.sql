-- AI face analysis verdict stored on each attendance record.
ALTER TABLE "AttendanceRecord" ADD COLUMN "aiVerdict" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "aiConfidence" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN "aiReason" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutAiVerdict" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutAiConfidence" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutAiReason" TEXT;

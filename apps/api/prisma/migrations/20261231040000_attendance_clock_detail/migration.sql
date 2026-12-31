-- Full clock analysis: the GPS fix at clock-in and clock-out, how far from the
-- branch each scan happened, and how long the shift ran.
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockInLat" REAL;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockInLon" REAL;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockInAccuracyM" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutLat" REAL;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutLon" REAL;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutAccuracyM" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN "clockOutDistanceM" INTEGER;
ALTER TABLE "AttendanceRecord" ADD COLUMN "workedMinutes" INTEGER;

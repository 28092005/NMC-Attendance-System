-- 013_enquiry_and_demo_statuses.sql
-- Sales Enquiries: NEW, CONTACTED, ONBOARD, NOT_INTERESTED (migrates CONVERTED -> ONBOARD, CLOSED -> NOT_INTERESTED).
-- Demo Requests: adds ACCEPTED, DECLINED, ONBOARD so Super Admin sees whether an org accepted or declined after a demo.

ALTER TABLE enquiries DROP CONSTRAINT IF EXISTS enquiries_status_check;
UPDATE enquiries SET status = 'ONBOARD' WHERE status = 'CONVERTED';
UPDATE enquiries SET status = 'NOT_INTERESTED' WHERE status = 'CLOSED';
ALTER TABLE enquiries ADD CONSTRAINT enquiries_status_check
  CHECK (status IN ('NEW', 'CONTACTED', 'ONBOARD', 'NOT_INTERESTED'));

ALTER TABLE demo_requests DROP CONSTRAINT IF EXISTS demo_requests_status_check;
ALTER TABLE demo_requests ADD CONSTRAINT demo_requests_status_check
  CHECK (status IN ('NEW', 'SCHEDULED', 'COMPLETED', 'ACCEPTED', 'DECLINED', 'ONBOARD', 'CLOSED'));

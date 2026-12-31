-- 014_remove_demo_closed_status.sql
-- Removes CLOSED option from demo_requests; existing CLOSED rows move to DECLINED.

ALTER TABLE demo_requests DROP CONSTRAINT IF EXISTS demo_requests_status_check;
UPDATE demo_requests SET status = 'DECLINED' WHERE status = 'CLOSED';
ALTER TABLE demo_requests ADD CONSTRAINT demo_requests_status_check
  CHECK (status IN ('NEW', 'SCHEDULED', 'COMPLETED', 'ACCEPTED', 'DECLINED', 'ONBOARD'));

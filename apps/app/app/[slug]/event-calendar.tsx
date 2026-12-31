import React from 'react';
import EventCalendarScreen from '../admin/event-calendar';
import { WorkspaceGuard } from '@/components/WorkspaceGuard';

export default function SlugEventCalendar() {
  return (
    <WorkspaceGuard>
      <EventCalendarScreen />
    </WorkspaceGuard>
  );
}

import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import './index.css';
import EventCheckIn from './pages/checkin/EventCheckIn';
import Home from './pages/checkin/Home';

// Admin pages and the gate kiosk load on demand so the student pages stay small and fast.
const AdminLayout = lazy(() => import('./pages/admin/AdminLayout'));
const LegacyEventPage = lazy(() => import('./pages/admin/AdminLayout').then((m) => ({ default: m.LegacyEventPage })));
const Signup = lazy(() => import('./pages/admin/Signup'));
const CheckIn = lazy(() => import('./pages/checkin/CheckIn'));
const Overview = lazy(() => import('./pages/admin/Overview'));
const Locations = lazy(() => import('./pages/admin/Locations'));
const ClassroomSlides = lazy(() => import('./pages/admin/ClassroomSlides'));
const Admins = lazy(() => import('./pages/admin/Admins'));
const Dashboard = lazy(() => import('./pages/admin/Dashboard'));
const EventSetup = lazy(() => import('./pages/admin/EventSetup'));
const Events = lazy(() => import('./pages/admin/Events'));
const Import = lazy(() => import('./pages/admin/Import'));
const Participants = lazy(() => import('./pages/admin/Participants'));
const Registrations = lazy(() => import('./pages/admin/Registrations'));
const Teams = lazy(() => import('./pages/admin/Teams'));
const Export = lazy(() => import('./pages/admin/Export'));
const Projects = lazy(() => import('./pages/admin/Projects'));
const ProjectSubmit = lazy(() => import('./pages/checkin/ProjectSubmit'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<div className="p-8 text-slate-400">Loading…</div>}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/admin/signup" element={<Signup />} />
          <Route path="/admin" element={<AdminLayout />}>
            {/* Layer 1: the events. */}
            <Route index element={<Events />} />
            <Route path="events" element={<Navigate to="/admin" replace />} />
            <Route path="events/new" element={<EventSetup create />} />
            {/* Layer 2: platform-wide pages. */}
            <Route path="overview" element={<Overview />} />
            <Route path="registrations" element={<Registrations />} />
            <Route path="locations" element={<Locations />} />
            <Route path="slides" element={<ClassroomSlides />} />
            <Route path="admins" element={<Admins />} />
            {/* Layer 3: inside one event. */}
            <Route path="events/:eventId">
              <Route index element={<Dashboard />} />
              <Route path="setup" element={<EventSetup />} />
              <Route path="import" element={<Import />} />
              <Route path="participants" element={<Participants />} />
              <Route path="teams" element={<Teams />} />
              <Route path="projects" element={<Projects />} />
              <Route path="export" element={<Export />} />
            </Route>
            {/* Links from before events had their own URLs. */}
            {['setup', 'import', 'participants', 'teams', 'projects', 'export'].map((page) => (
              <Route key={page} path={page} element={<LegacyEventPage page={page} />} />
            ))}
          </Route>
          <Route path="/gate/:eventId" element={<CheckIn />} />
          {/* Public event page from the QR code, e.g. /hyderabad/18-oct-2026 */}
          <Route path="/:location/:slug" element={<EventCheckIn />} />
          <Route path="/:location/:slug/project" element={<ProjectSubmit />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);

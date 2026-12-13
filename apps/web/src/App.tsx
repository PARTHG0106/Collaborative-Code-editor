import React, { Suspense, lazy, useEffect, useRef } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation, useParams, useNavigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import ProtectedRoute from './components/ProtectedRoute';
import Landing from './pages/Landing';
import Login from './pages/Login';
import { SpeedInsights } from '@vercel/speed-insights/react';
import './App.css';
import './site.css';

// Landing and Login stay in the entry chunk: they are the first paint for a
// cold visitor, so a second network round trip there would be a regression.
//
// Everything below is behind a click or behind auth. The IDE in particular
// pulls in Monaco and xterm, which dominated the entry bundle even though the
// landing page never renders them.
const Register = lazy(() => import('./pages/Register'));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'));
const Dashboard = lazy(() => import('./pages/Dashboard'));
const IDELayout = lazy(() =>
  import('./components/ide/IDELayout').then((m) => ({ default: m.IDELayout })),
);

/** Shown while a lazy route chunk is in flight. */
const RouteFallback: React.FC = () => (
  <div className="min-h-screen w-full flex items-center justify-center">
    <div className="site-muted text-sm" role="status">Loading…</div>
  </div>
);

const RouteTitle: React.FC = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    const pages: Record<string, string> = {
      '/': 'Collaborative code editor',
      '/login': 'Sign in',
      '/register': 'Create an account',
      '/verify-email': 'Verify email',
      '/dashboard': 'Workspaces',
    };
    const title = pages[pathname.replace(/\/$/, '') || '/']
      ?? (/^\/workspace\/[^/]+\/?$/.test(pathname) ? 'Workspace' : 'Page not found');
    document.title = `${title} · SyncScript`;
  }, [pathname]);
  return null;
};

const NotFound: React.FC = () => {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <main className="site-container site-not-found">
      <p className="site-eyebrow">404</p>
      <h1 ref={heading} tabIndex={-1}>Page not found</h1>
      <p className="site-muted">This link may have changed. Return home or open your workspaces to continue.</p>
      <div className="site-not-found-actions">
        <Link className="site-button site-button-primary" to="/">Go home</Link>
        <Link className="site-button" to="/dashboard">Open workspaces</Link>
      </div>
    </main>
  );
};

// Wrapper to extract route params and pass to IDELayout
const WorkspacePage: React.FC = () => {
  const { workspaceId } = useParams<{ workspaceId: string }>();
  const navigate = useNavigate();
  if (!workspaceId) return null;
  return <IDELayout workspaceId={workspaceId} onBack={() => navigate('/dashboard')} />;
};

function App() {
  return (
    <ThemeProvider>
      <BrowserRouter>
        <RouteTitle />
        <AuthProvider>
          <Routes>
            {/* IDE Route - full screen, no floating paths */}
            <Route
              path="/workspace/:workspaceId"
              element={
                <ProtectedRoute>
                  <Suspense fallback={<RouteFallback />}>
                    <WorkspacePage />
                  </Suspense>
                </ProtectedRoute>
              }
            />

            {/* Public pages and workspace management share a restrained site theme. */}
            <Route
              path="*"
              element={
                <div className="site-shell">
                    <Suspense fallback={<RouteFallback />}>
                      <Routes>
                        <Route path="/" element={<Landing />} />
                        <Route path="/login" element={<Login />} />
                        <Route path="/register" element={<Register />} />
                        <Route path="/verify-email" element={<VerifyEmail />} />
                        <Route
                          path="/dashboard"
                          element={
                            <ProtectedRoute>
                              <Dashboard />
                            </ProtectedRoute>
                          }
                        />
                        <Route path="*" element={<NotFound />} />
                      </Routes>
                    </Suspense>
                </div>
              }
            />
          </Routes>
          <SpeedInsights />
        </AuthProvider>
      </BrowserRouter>
    </ThemeProvider>
  );
}

export default App;

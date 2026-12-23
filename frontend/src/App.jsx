import { Fragment, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, getDateFormat } from './api.js';
import { useAuth } from './auth.jsx';
import { DialogHost, Icon, IconButton, Modal } from './components.jsx';
import GlobalSearch from './GlobalSearch.jsx';
import AccountMenu from './AccountMenu.jsx';
import NotificationBell from './NotificationBell.jsx';
import Account from './pages/Account.jsx';
import Login from './pages/Login.jsx';
import { BrandLogo, useBrandNames } from './Brand.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Flows from './pages/Flows.jsx';
import FlowEditor from './pages/FlowEditor.jsx';
import Runs from './pages/Runs.jsx';
import RunDetail from './pages/RunDetail.jsx';
import Operators from './pages/Operators.jsx';
import OperatorDetail from './pages/OperatorDetail.jsx';
import OperatorEditor from './pages/OperatorEditor.jsx';
import Storage from './pages/Storage.jsx';
import DataSourcesPage from './pages/DataSources.jsx';
import Docs from './pages/Docs.jsx';
import Users from './pages/Users.jsx';
import Transfer from './pages/Transfer.jsx';
import AdminSettings from './pages/AdminSettings.jsx';
import AuditLog from './pages/AuditLog.jsx';
import Notifications from './pages/Notifications.jsx';
import Usage from './pages/Usage.jsx';
import Datasets, { DatasetPage, datasetLink } from './pages/Datasets.jsx';
import Search from './pages/Search.jsx';
import QualityChecks from './pages/QualityChecks.jsx';
import CheckRules, { CheckRuleDetail, NewCheckRule } from './pages/CheckRules.jsx';
import Lineage from './pages/Lineage.jsx';
import Impact from './pages/Impact.jsx';
import TranslateHost from './TranslateMode.jsx';
import { loadSaved } from './translations.js';
import { currentLanguage } from './i18n.js';

// sidebar: Dashboard on top, then the groups in this order, Admin (admins), Docs at the bottom.
// [path, label key (common:nav.*), icon, exact match]
const NAV = [['/', 'dashboard', 'dashboard', true]];
// [group label key (common:nav.*), [[path, label key, icon], …]]
const GROUPS = [
  ['catalogGroup', [['/search', 'search', 'search'], ['/datasets', 'datasets', 'datasets'], ['/lineage', 'lineage', 'lineage']]],
  ['pipelinesGroup', [['/flows', 'flows', 'canvas'], ['/runs', 'runs', 'run'], ['/operators', 'operators', 'operators']]],
  ['qualityGroup', [['/checks', 'checks', 'checks'], ['/check-rules', 'checkRules', 'rules']]],
  ['connectionsGroup', [['/storage', 'storage', 'storage'], ['/datasources', 'datasources', 'datasources']]],
];
const DOCS_NAV = [['/docs', 'docs', 'docs']];
// the admin pages: [path, label key (common:nav.*), icon]
const ADMIN_NAV = [
  ['/admin/users', 'users', 'users'],
  ['/admin/settings', 'settings', 'settings'],
  ['/admin/usage', 'usage', 'usage'],
  ['/admin/audit', 'audit', 'audit'],
  ['/admin/transfer', 'transfer', 'transfer'],
];

/** The old Data assets page (/assets/<name>): its exported dataset's page now. */
function AssetRedirect() {
  const { name } = useParams();
  return <Navigate to={datasetLink(`asset:${name}`)} replace />;
}

/** One sidebar link (its label as a tooltip when the sidebar is narrow). */
function NavItem({ to, end, label, icon, min }) {
  return <NavLink to={to} end={end} title={min ? label : undefined}><Icon name={icon} /><span className="nav-label">{label}</span></NavLink>;
}

export default function App() {
  const { t } = useTranslation('common');
  const { name: brandName, custom: brandCustom } = useBrandNames();
  const { user, ready, logout, can } = useAuth();
  const location = useLocation();
  const [navOpen, setNavOpen] = useState(false); // narrow screens: the sidebar slides in over the page
  // wide screens: the sidebar can be minimized to its icons (remembered in this browser)
  const [navMin, setNavMin] = useState(() => localStorage.getItem('idfp.nav.min') === '1');
  const toggleMin = () => setNavMin((m) => { localStorage.setItem('idfp.nav.min', m ? '0' : '1'); return !m; });
  useEffect(() => setNavOpen(false), [location.pathname]);
  // texts saved in the app (translate mode) over the built locale files: for the UI's language, at sign-in and when it changes
  useEffect(() => {
    if (!user) return undefined;
    const load = () => loadSaved(currentLanguage());
    load();
    window.addEventListener('idfp:language', load);
    return () => window.removeEventListener('idfp:language', load);
  }, [user]);
  if (!ready) return <div className="center muted">{t('loading')}</div>;
  if (!user) return location.pathname === '/login' ? <Login /> : <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (location.pathname === '/login' && location.search.includes('preview')) return <Login />; // Admin → Settings → Sign-in page: see it while signed in
  const fullBleed = /^\/flows\/[^/]+$/.test(location.pathname);
  return (
    <div className={`layout${navOpen ? ' nav-open' : ''}${navMin ? ' nav-min' : ''}`}>
      {/* the sidebar runs the full height: logo and platform name on top, then the pages */}
      <aside className="sidebar">
        <div className="side-brand">
          <NavLink to="/" className="brand-link" title={brandName}>
            <BrandLogo size={40} />
            {brandCustom
              ? <span className="brand-text custom"><b>{brandName}</b></span>
              : <span className="brand-text"><b>{t('brand.short')}</b><span>{brandName}</span></span>}
          </NavLink>
          <span className="nav-collapse"><IconButton icon="sidebar" side="below" label={navMin ? t('sidebar.open') : t('sidebar.close')} onClick={toggleMin} /></span>
        </div>
        <nav>
          {NAV.map(([to, key, icon, end]) => <NavItem key={to} to={to} end={end} label={t(`nav.${key}`)} icon={icon} min={navMin} />)}
          {GROUPS.map(([group, items]) => (
            <Fragment key={group}>
              <div className="nav-group">{t(`nav.${group}`)}</div>
              {items.map(([to, key, icon]) => <NavItem key={to} to={to} label={t(`nav.${key}`)} icon={icon} min={navMin} />)}
            </Fragment>
          ))}
          {can('admin') && (
            <>
              <div className="nav-group">{t('nav.adminGroup')}</div>
              {ADMIN_NAV.map(([to, key, icon]) => <NavItem key={to} to={to} label={t(`nav.${key}`)} icon={icon} min={navMin} />)}
            </>
          )}
          <div className="nav-group nav-gap" />
          {DOCS_NAV.map(([to, key, icon]) => <NavItem key={to} to={to} label={t(`nav.${key}`)} icon={icon} min={navMin} />)}
        </nav>
      </aside>
      <div className="nav-scrim" onClick={() => setNavOpen(false)} />
      <div className="main">
        {/* the top bar over the work area: search, bell, account (narrow screens: ☰ and the logo first) */}
        <header className="topbar">
          <span className="nav-toggle"><IconButton icon="menu" side="below" label={t('menu.show')} onClick={() => setNavOpen((o) => !o)} /></span>
          <NavLink to="/" className="top-brand" title={brandName}><BrandLogo size={30} /><span className="brand-name">{brandName}</span></NavLink>
          <GlobalSearch />
          <NotificationBell />
          <AccountMenu user={user} onLogout={logout} />
        </header>
        {can('admin') && <TranslateHost />}
        <main className={fullBleed ? 'content full' : 'content'} key={getDateFormat()}>{/* redrawn when the date format changes */}
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/flows" element={<Flows />} />
            <Route path="/flows/:id" element={<FlowEditor />} />
            <Route path="/runs" element={<Runs />} />
            <Route path="/runs/:id" element={<RunDetail />} />
            <Route path="/operators" element={<Operators />} />
            <Route path="/operators/new" element={<OperatorEditor />} />
            <Route path="/operators/:name" element={<OperatorDetail />} />
            <Route path="/assets" element={<Navigate to="/datasets?kind=asset" replace />} />
            <Route path="/assets/:name" element={<AssetRedirect />} />
            <Route path="/search" element={<Search />} />
            <Route path="/checks" element={<QualityChecks />} />
            <Route path="/storage" element={<Storage />} />
            <Route path="/datasources" element={<DataSourcesPage />} />
            <Route path="/datasets" element={<Datasets />} />
            <Route path="/lineage" element={<Lineage />} />
            <Route path="/impact" element={<Impact />} />
            <Route path="/datasets/*" element={<DatasetPage />} />
            <Route path="/check-rules" element={<CheckRules />} />
            <Route path="/check-rules/new" element={<NewCheckRule />} />
            <Route path="/check-rules/:name" element={<CheckRuleDetail />} />
            <Route path="/account" element={<Account />} />
            <Route path="/notifications" element={<Notifications />} />
            <Route path="/docs" element={<Docs />} />
            <Route path="/docs/:slug" element={<Docs />} />
            <Route path="/admin/users" element={can('admin') ? <Users /> : <p className="muted">{t('adminOnly.users')}</p>} />
            <Route path="/admin/transfer" element={can('admin') ? <Transfer /> : <p className="muted">{t('adminOnly.transfer')}</p>} />
            <Route path="/admin/settings" element={can('admin') ? <AdminSettings /> : <p className="muted">{t('adminOnly.settings')}</p>} />
            <Route path="/admin/audit" element={can('admin') ? <AuditLog /> : <p className="muted">{t('adminOnly.audit')}</p>} />
            <Route path="/admin/usage" element={can('admin') ? <Usage /> : <p className="muted">{t('adminOnly.usage')}</p>} />
            <Route path="/login" element={<Navigate to="/" replace />} />
            <Route path="*" element={<p className="muted">{t('pageNotFound')}</p>} />
          </Routes>
          <DialogHost />
        </main>
      </div>
    </div>
  );
}

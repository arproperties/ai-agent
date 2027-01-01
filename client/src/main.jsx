import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import Crash from './components/Crash';
import UpdateBar from './components/UpdateBar';
import { watchForErrors } from './lib/report';
import { fetched } from './lib/update';
import { startTheme } from './lib/theme';
import './index.css';

// Before the first render, so a fault while the app is still starting is still heard.
watchForErrors();
startTheme();

// The public rental application (/apply) is its own page: no sign-in, and none of the app.
const ApplyPage = lazy(() => fetched(() => import('./components/ApplyPage')));
const applying = /^\/apply\/?$/i.test(window.location.pathname);
// Asking about an apartment or a tour (/interest, /tour), the same way.
const InterestPage = lazy(() => fetched(() => import('./components/InterestPage')));
const asking = /^\/(interest|tour)\/?$/i.test(window.location.pathname);
// A tenant signing their lease (/sign/<key>), the same way: its own page, no sign-in.
const SignPage = lazy(() => fetched(() => import('./components/SignPage')));
const signing = /^\/sign\/[\w-]+\/?$/.test(window.location.pathname);
// The tenant portal (/portal…): tenants' own accounts, signed in apart from staff (server/portal.js).
const PortalApp = lazy(() => fetched(() => import('./components/portal/PortalApp')));
const portal = /^\/portal(\/|$)/.test(window.location.pathname);

// The privacy policy and the text message terms are plain pages of their own (public/privacy.html,
// public/terms.html), and so is how to delete an account: /privacy, /terms and /delete-account go to them.
const reading = /^\/(privacy|terms|delete-account)\/?$/i.exec(window.location.pathname);
// The tenants' app has a short address to put on a letter or a sign: jnrpro.co/app.
if (/^\/app\/?$/i.test(window.location.pathname)) window.location.replace('/portal');
else if (reading) window.location.replace(`/${reading[1].toLowerCase()}.html${window.location.hash}`);
else createRoot(document.getElementById('root')).render(
  <StrictMode>
    {/* Outside <Crash>, and beside <App/> rather than inside it: the login screen
        returns early from App, and the background should be there for it too. */}
    <Crash>
      {applying ? <Suspense fallback={null}><ApplyPage /></Suspense> : asking ? <Suspense fallback={null}><InterestPage /></Suspense> : portal ? <Suspense fallback={null}><PortalApp /></Suspense> : signing ? <Suspense fallback={null}><SignPage /></Suspense> : <App />}
      <UpdateBar />
    </Crash>
  </StrictMode>
);

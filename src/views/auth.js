import { html } from '../html.js';
import { csrfField, errorBlock } from './layout.js';

const G_LOGO = html`<svg class="g-logo" viewBox="0 0 48 48" width="18" height="18" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.6 13.3l7.9 6.2C12.4 13.7 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.1 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.4c-.5 2.9-2.2 5.3-4.6 6.9l7.4 5.7c4.3-4 6.9-9.9 6.9-17.1z"/><path fill="#FBBC05" d="M10.5 28.5c-.5-1.4-.8-2.9-.8-4.5s.3-3.1.8-4.5l-7.9-6.2C.9 16.6 0 20.2 0 24s.9 7.4 2.6 10.7l7.9-6.2z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.4-5.7c-2.1 1.4-4.8 2.3-8.5 2.3-6.3 0-11.6-4.2-13.5-10l-7.9 6.2C6.6 42.6 14.6 48 24 48z"/></svg>`;

const googleButton = (label, next = '') => html`
<a class="btn btn-block btn-google" href="/auth/google${next && next !== '/dashboard' ? `?next=${encodeURIComponent(next)}` : ''}">${G_LOGO}<span>${label}</span></a>
<div class="or"><span>or</span></div>`;

const shell = (title, sub, body) => html`
<div class="auth">
  <h1>${title}</h1>
  ${sub ? html`<p class="muted">${sub}</p>` : ''}
  ${body}
</div>`;

export const signupPage = ({ csrf, error, values = {}, beta, google }) =>
  shell(
    'Create your account',
    beta ? 'Free during the beta. Takes a minute.' : 'Start on the Free plan. Takes a minute.',
    html`${errorBlock(error)}
${google ? googleButton('Sign up with Google') : ''}
<form method="post" action="/signup" class="form">
  ${csrfField(csrf)}
  <label>Artist name <input name="display_name" required maxlength="80" value="${values.display_name}" autocomplete="name"></label>
  <label>Profile address
    <span class="input-prefix"><span>/artist/</span><input name="handle" required pattern="[a-zA-Z0-9_\\-]{3,30}" maxlength="30" value="${values.handle}" autocomplete="username"></span>
    <small class="muted">3–30 letters, numbers, - or _</small></label>
  <label>E-mail <input type="email" name="email" required maxlength="200" value="${values.email}" autocomplete="email"></label>
  <label>Password <input type="password" name="password" required minlength="10" maxlength="200" autocomplete="new-password">
    <small class="muted">At least 10 characters</small></label>
  <label class="check"><input type="checkbox" name="terms" value="1" required> I confirm I own the rights to the works I register and accept the <a href="/terms" target="_blank">terms</a>.</label>
  <button class="btn btn-block">Create account</button>
</form>
<p class="muted small">Already have an account? <a href="/login">Sign in</a></p>`,
  );

export const loginPage = ({ csrf, error, next, email, google }) =>
  shell(
    'Sign in',
    '',
    html`${errorBlock(error)}
${google ? googleButton('Continue with Google', next) : ''}
<form method="post" action="/login" class="form">
  ${csrfField(csrf)}
  <input type="hidden" name="next" value="${next}">
  <label>E-mail <input type="email" name="email" required value="${email}" autocomplete="email"></label>
  <label>Password <input type="password" name="password" required autocomplete="current-password"></label>
  <button class="btn btn-block">Sign in</button>
</form>
<p class="muted small"><a href="/forgot">Forgot your password?</a> · New here? <a href="/signup">Create an account</a></p>`,
  );

export const forgotPage = ({ csrf }) =>
  shell(
    'Reset your password',
    "Enter your e-mail and we'll send you a link to choose a new password.",
    html`<form method="post" action="/forgot" class="form">
  ${csrfField(csrf)}
  <label>E-mail <input type="email" name="email" required autocomplete="email"></label>
  <button class="btn btn-block">Send reset link</button>
</form>`,
  );

export const resetPage = ({ csrf, token, error }) =>
  shell(
    'Choose a new password',
    '',
    html`${errorBlock(error)}
<form method="post" action="/reset" class="form">
  ${csrfField(csrf)}
  <input type="hidden" name="token" value="${token}">
  <label>New password <input type="password" name="password" required minlength="10" maxlength="200" autocomplete="new-password"></label>
  <button class="btn btn-block">Save password</button>
</form>`,
  );

export const googleSignupPage = ({ csrf, error, email, values = {}, beta }) =>
  shell(
    'Almost done',
    html`Signing up as <strong>${email}</strong> with Google.${beta ? ' Free during the beta.' : ''}`,
    html`${errorBlock(error)}
<form method="post" action="/signup/google" class="form">
  ${csrfField(csrf)}
  <label>Artist name <input name="display_name" required maxlength="80" value="${values.display_name}" autocomplete="name"></label>
  <label>Profile address
    <span class="input-prefix"><span>/artist/</span><input name="handle" required pattern="[a-zA-Z0-9_\\-]{3,30}" maxlength="30" value="${values.handle}" autocomplete="username"></span>
    <small class="muted">3–30 letters, numbers, - or _</small></label>
  <label class="check"><input type="checkbox" name="terms" value="1" required> I confirm I own the rights to the works I register and accept the <a href="/terms" target="_blank">terms</a>.</label>
  <button class="btn btn-block">Create account</button>
</form>
<p class="muted small">Wrong Google account? <a href="/auth/google">Choose another</a> · <a href="/signup">Sign up with e-mail instead</a></p>`,
  );

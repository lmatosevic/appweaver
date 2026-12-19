import { randomBytes } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CaptchaConfig, TemplateEngine } from '@appweaver/common';
import { inject, LocaleService, TranslationParams } from '@appweaver/core';
import {
  authPagesConfig,
  recaptchaConfig,
  turnstileConfig
} from '../security-config';
import { queryLocale } from './page-util';

/** A page of the authentication, the `auth/<page>.html` template when the application has one. */
export type AuthPage =
  | 'sign-in'
  | 'password'
  | 'two-factor'
  | 'forgot-password'
  | 'reset-password'
  | 'message';

/** The data of a page, rendered by its template or by the built-in plain HTML. */
export type AuthPageData = {
  /** `message`: the title of the page */
  title?: string;
  /** `message`: its text; `sign-in`: who asks the user to sign in, when the flow tells */
  message?: string;
  /** `sign-in`: the links of the OAuth2 providers, with their translated names */
  providers?: { name: string; label: string; url: string }[];
  /** The URL the form posts to, and its single-use state; on `sign-in`, only with the password form */
  action?: string;
  state?: string;
  /** The HTML of the bot checks of the form, written inside it unescaped */
  captcha?: string;
  /** `sign-in`: the page asking for a password reset, when it is served */
  forgotPasswordUrl?: string;
  /** `two-factor`: the methods of the user, and what to enter for the selected one */
  methods?: { value: string; label: string; selected: boolean }[];
  hint?: string;
  /** The error of a form, or of the `message` page */
  error?: string;
};

/** How a page is sent. */
export type AuthPageOptions = {
  /** The locale of the texts */
  locale?: string;
  /** The status of the response. Default: `200`. */
  status?: number;
  /** The bot checks of the form of the page, rendered into its `captcha` */
  captcha?: CaptchaConfig;
};

const TITLE_KEYS: Record<Exclude<AuthPage, 'message'>, string> = {
  'sign-in': 'auth.signIn.title',
  password: 'auth.password.title',
  'two-factor': 'auth.twoFactor.title',
  'forgot-password': 'auth.forgotPassword.title',
  'reset-password': 'auth.resetPassword.title'
};

/** The name of the form field of the token of each bot check, set by its script. */
export const CAPTCHA_FIELDS = {
  recaptcha: 'g-recaptcha-response',
  turnstile: 'cf-turnstile-response'
};

/**
 * The locale of a request, resolved along the fallbacks: the one of its `locale` query, otherwise the first of its
 * `Accept-Language` header.
 */
export function requestLocale(request: FastifyRequest): string | undefined {
  return (
    queryLocale(request) ??
    (request.headers['accept-language']?.split(/[,;]/)[0]?.trim() || undefined)
  );
}

/** Translates a key of the pages into a locale. */
export function translate(
  key: string,
  locale?: string,
  params?: TranslationParams
): string {
  return inject(LocaleService).translate(key, locale, params);
}

/**
 * The action a reCAPTCHA token of a page is issued and verified for: the one of the API route, its hyphens replaced,
 * since the script of reCAPTCHA v3 takes only letters, digits, slashes and underscores.
 *
 * @param {string} action - The action of the API route, i.e. `send-reset-password`.
 * @return {string} The action of the page.
 */
export function recaptchaPageAction(action: string): string {
  return action.replaceAll('-', '_');
}

/**
 * Whether a form of the pages can pass the bot checks its route requires: each one has its site key.
 *
 * @param {CaptchaConfig} captcha - The bot checks of the route.
 * @return {boolean} Whether the form can be offered.
 */
export function captchaRenderable(captcha: CaptchaConfig): boolean {
  return (
    (!captcha.recaptchaAction || !!recaptchaConfig.SITE_KEY) &&
    (!captcha.turnstileAction || !!turnstileConfig.SITE_KEY)
  );
}

/**
 * Sends a page of the authentication, never cached, framed nor telling its URL to another site: the
 * `auth/<page>.html` template of the template engine when the application has one, otherwise a plain HTML page.
 *
 * @param {FastifyReply} reply - The reply.
 * @param {AuthPage} page - The page.
 * @param {AuthPageData} data - The data of the page.
 * @param {AuthPageOptions} [options] - The locale, the status and the bot checks of the page.
 * @return {Promise<FastifyReply>} The reply.
 */
export async function sendAuthPage(
  reply: FastifyReply,
  page: AuthPage,
  data: AuthPageData,
  options: AuthPageOptions = {}
): Promise<FastifyReply> {
  const { locale, status = 200, captcha = {} } = options;
  const nonce = randomBytes(16).toString('base64url');
  const pageData: AuthPageData = {
    ...data,
    ...(captcha.recaptchaAction || captcha.turnstileAction
      ? { captcha: captchaHtml(captcha, nonce) }
      : {})
  };
  const engine = inject(TemplateEngine, false);
  const name = `auth/${page}.html`;
  const html =
    engine && (await engine.hasTemplate(name, locale))
      ? await engine.render(name, pageData, { locale })
      : plainPage(page, pageData, (key, params) =>
          escapeHtml(translate(key, locale, params))
        );
  return reply
    .code(status)
    .headers({
      'cache-control': 'no-store',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': contentSecurityPolicy(captcha, nonce)
    })
    .type('text/html; charset=utf-8')
    .send(html);
}

/** The policy of a page: nothing but the styles, images and fonts of the application, and its bot checks. */
function contentSecurityPolicy(captcha: CaptchaConfig, nonce: string): string {
  const custom = authPagesConfig.CONTENT_SECURITY_POLICY;
  if (custom) {
    return custom.replaceAll('{nonce}', nonce);
  }
  const scripts: string[] = [];
  const frames: string[] = [];
  const connections: string[] = [];
  if (captcha.recaptchaAction) {
    scripts.push(
      'https://www.google.com/recaptcha/',
      'https://www.gstatic.com/recaptcha/'
    );
    frames.push(
      'https://www.google.com/recaptcha/',
      'https://recaptcha.google.com/recaptcha/'
    );
    connections.push('https://www.google.com/recaptcha/');
  }
  if (captcha.turnstileAction) {
    scripts.push('https://challenges.cloudflare.com');
    frames.push('https://challenges.cloudflare.com');
  }
  return [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    ...(scripts.length
      ? [
          `script-src 'nonce-${nonce}' ${scripts.join(' ')}`,
          `frame-src ${frames.join(' ')}`
        ]
      : []),
    ...(connections.length ? [`connect-src ${connections.join(' ')}`] : []),
    "base-uri 'none'",
    "frame-ancestors 'none'"
  ].join('; ');
}

/** The scripts and fields of the bot checks of a form, each setting the field of its token before the form is sent. */
function captchaHtml(captcha: CaptchaConfig, nonce: string): string {
  const e = escapeHtml;
  let html = '';
  if (captcha.turnstileAction) {
    html +=
      `<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer nonce="${nonce}"></script>` +
      `<div class="cf-turnstile" data-sitekey="${e(turnstileConfig.SITE_KEY ?? '')}" data-action="${e(captcha.turnstileAction)}"></div>`;
  }
  if (captcha.recaptchaAction) {
    const siteKey = recaptchaConfig.SITE_KEY ?? '';
    const options = {
      action: recaptchaPageAction(captcha.recaptchaAction)
    };
    html +=
      `<input type="hidden" name="${CAPTCHA_FIELDS.recaptcha}">` +
      `<script src="https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(siteKey)}" nonce="${nonce}"></script>` +
      // The token is issued when the form is sent, since it expires in two minutes
      `<script nonce="${nonce}">(function(){var i=document.currentScript.previousElementSibling.previousElementSibling,f=i.form,d=false;` +
      `f.addEventListener('submit',function(e){if(d){return;}e.preventDefault();grecaptcha.ready(function(){` +
      `grecaptcha.execute(${scriptValue(siteKey)},${scriptValue(options)}).then(function(t){i.value=t;d=true;f.submit();});});});})();</script>`;
  }
  return html;
}

/** A value written into an inline script as JSON, never closing the script. */
function scriptValue(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

function plainPage(
  page: AuthPage,
  data: AuthPageData,
  t: (key: string, params?: Record<string, string>) => string
): string {
  const e = (text = '') => escapeHtml(text);
  const form = (fields: string) =>
    `<form method="post" action="${e(data.action)}"><input type="hidden" name="state" value="${e(data.state)}">${fields}${data.captcha ?? ''}</form>`;
  let body = '';
  switch (page) {
    case 'sign-in':
      body =
        (data.message ? `<p>${e(data.message)}</p>` : '') +
        (data.providers?.length
          ? '<ul>' +
            data.providers
              .map(
                ({ label, url }) =>
                  `<li><a href="${e(url)}">${t('auth.signIn.continue', { provider: label })}</a></li>`
              )
              .join('') +
            '</ul>'
          : '') +
        (data.action
          ? (data.providers?.length ? `<p>${t('auth.signIn.or')}</p>` : '') +
            form(
              `<p><label>${t('auth.signIn.username')} <input type="email" name="username" autocomplete="username" required></label></p>` +
                `<p><label>${t('auth.signIn.password')} <input type="password" name="password" autocomplete="current-password" required></label></p>` +
                `<button>${t('auth.signIn.submit')}</button>`
            ) +
            (data.forgotPasswordUrl
              ? `<p><a href="${e(data.forgotPasswordUrl)}">${t('auth.signIn.forgotPassword')}</a></p>`
              : '')
          : '');
      break;
    case 'password':
      body =
        `<p>${t('auth.password.message')}</p>` +
        form(
          `<p><label>${t('auth.password.label')} <input type="password" name="password" autocomplete="current-password" required autofocus></label></p>` +
            `<button>${t('auth.password.submit')}</button>`
        );
      break;
    case 'two-factor':
      body =
        `<p>${e(data.hint)}</p>` +
        form(
          // The verify button first, the one submitting with Enter
          `<p><label>${t('auth.twoFactor.label')} <input name="code" autocomplete="one-time-code" autofocus></label></p>` +
            `<p><button name="action" value="verify">${t('auth.twoFactor.submit')}</button></p>` +
            `<p><label>${t('auth.twoFactor.method')} <select name="method">` +
            (data.methods ?? [])
              .map(
                ({ value, label, selected }) =>
                  `<option value="${e(value)}"${selected ? ' selected' : ''}>${e(label)}</option>`
              )
              .join('') +
            `</select></label> <button name="action" value="resend">${t('auth.twoFactor.resend')}</button></p>`
        );
      break;
    case 'forgot-password':
      body =
        `<p>${t('auth.forgotPassword.message')}</p>` +
        form(
          `<p><label>${t('auth.forgotPassword.label')} <input type="email" name="email" autocomplete="username" required autofocus></label></p>` +
            `<button>${t('auth.forgotPassword.submit')}</button>`
        );
      break;
    case 'reset-password':
      body = form(
        `<p><label>${t('auth.resetPassword.label')} <input type="password" name="password" autocomplete="new-password" required autofocus></label></p>` +
          `<p><label>${t('auth.resetPassword.confirm')} <input type="password" name="confirmPassword" autocomplete="new-password" required></label></p>` +
          `<button>${t('auth.resetPassword.submit')}</button>`
      );
      break;
    case 'message':
      body = data.message ? `<p>${e(data.message)}</p>` : '';
  }
  const title = page === 'message' ? e(data.title) : t(TITLE_KEYS[page]);
  const error = data.error ? `<p role="alert">${e(data.error)}</p>` : '';
  return (
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
    `<title>${title}</title></head><body><h1>${title}</h1>${error}${body}</body></html>`
  );
}

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        char
      ]!
  );
}

export const APP_NAME = 'Hesab Kitab App';

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STYLES = `
*,
*::before,
*::after {
  box-sizing: border-box;
}

:root {
  color-scheme: light;
  --bg: #ffffff;
  --surface: #f6f7f5;
  --border: rgba(16, 28, 22, 0.1);
  --text: #121a16;
  --text-secondary: rgba(18, 26, 22, 0.62);
  --text-tertiary: rgba(18, 26, 22, 0.42);
  --control: #121a16;
  --on-control: #ffffff;
  --negative: #a11203;
  --radius-md: 14px;
  --radius-lg: 20px;
  --radius-pill: 999px;
}

html {
  -webkit-text-size-adjust: 100%;
}

body {
  margin: 0;
  min-height: 100vh;
  background: var(--bg);
  color: var(--text);
  font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI',
    Roboto, sans-serif;
  font-size: 15px;
  line-height: 1.6;
  -webkit-font-smoothing: antialiased;
}

.shell {
  max-width: 640px;
  margin: 0 auto;
  padding: 56px 24px 72px;
}

.brand {
  color: var(--text-tertiary);
  font-size: 13px;
  font-weight: 500;
}

h1 {
  margin: 8px 0 8px;
  font-size: 32px;
  font-weight: 600;
  letter-spacing: -0.5px;
  line-height: 1.2;
}

.lede {
  margin: 0;
  color: var(--text-secondary);
}

.updated {
  margin: 8px 0 0;
  color: var(--text-tertiary);
  font-size: 13px;
}

.card,
.notice {
  margin-top: 32px;
  padding-top: 32px;
  border-top: 1px solid var(--border);
}

h2 {
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: 600;
}

.notice h2 {
  color: var(--negative);
}

section p,
section ul {
  margin: 0 0 12px;
  color: var(--text-secondary);
}

section p:last-child,
section ul:last-child {
  margin-bottom: 0;
}

section ul {
  padding-left: 20px;
}

section li {
  margin-bottom: 6px;
}

section li:last-child {
  margin-bottom: 0;
}

strong {
  color: var(--text);
  font-weight: 600;
}

form {
  margin-top: 20px;
}

.field {
  margin-bottom: 14px;
}

label {
  display: block;
  margin-bottom: 6px;
  color: var(--text-secondary);
  font-size: 13px;
  font-weight: 500;
}

input[type='text'],
input[type='password'] {
  width: 100%;
  height: 50px;
  padding: 0 16px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 16px;
}

input[type='text']:focus,
input[type='password']:focus {
  outline: none;
  border-color: var(--text-tertiary);
  background: var(--bg);
}

.check {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  margin: 20px 0 24px;
}

.check input {
  width: 20px;
  height: 20px;
  margin: 2px 0 0;
  flex: none;
  accent-color: var(--control);
}

.check label {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 400;
}

button {
  width: 100%;
  height: 52px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--control);
  color: var(--on-control);
  font-family: inherit;
  font-size: 16px;
  font-weight: 600;
  cursor: pointer;
}

button:hover {
  opacity: 0.88;
}

.error,
.done {
  margin: 32px 0 0;
  padding: 14px 18px;
  border-radius: var(--radius-md);
  background: var(--surface);
  font-size: 14px;
  font-weight: 500;
}

.error {
  color: var(--negative);
}

.done {
  color: var(--text);
}

footer {
  margin-top: 48px;
  padding-top: 24px;
  border-top: 1px solid var(--border);
  color: var(--text-tertiary);
  font-size: 13px;
}

footer p {
  margin: 0 0 6px;
}

a {
  color: var(--text);
  font-weight: 500;
  text-decoration: underline;
  text-decoration-color: var(--border);
  text-underline-offset: 3px;
}

a:hover {
  text-decoration-color: var(--text);
}

@media (max-width: 480px) {
  .shell {
    padding: 36px 18px 56px;
  }

  h1 {
    font-size: 28px;
  }
}
`;

export interface PageOptions {
  title: string;
  heading: string;
  lede: string;
  body: string;
  footer: string;
}

export function renderPage(options: PageOptions): string {
  return `<!doctype html>
<html lang="az">
  <head>
    <meta charset="utf-8" />
    <meta name="color-scheme" content="light" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="index, follow" />
    <title>${escapeHtml(options.title)} · ${APP_NAME}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      rel="stylesheet"
      href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap"
    />
    <style>${STYLES}</style>
  </head>
  <body>
    <main class="shell">
      <span class="brand">${APP_NAME}</span>
      <h1>${escapeHtml(options.heading)}</h1>
      <p class="lede">${escapeHtml(options.lede)}</p>
${options.body}
      <footer>
${options.footer}
      </footer>
    </main>
  </body>
</html>
`;
}

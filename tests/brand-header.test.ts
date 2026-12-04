import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GitHubRepositoryLink } from '../client/DirectoryBrand';

test('brand header links to the public GitHub repository in an isolated tab', () => {
  const html = renderToStaticMarkup(createElement(GitHubRepositoryLink));
  assert.match(html, /<a\b[^>]* href="https:\/\/github\.com\/x2547412\/a2aroom"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noopener noreferrer"/);
  assert.match(html, /aria-label="GitHub (repository|リポジトリ)"/);
  assert.match(html, /<svg\b[^>]*fill="currentColor"[^>]*aria-hidden="true"/);
});

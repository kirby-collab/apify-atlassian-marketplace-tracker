import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAppInput, keyFromHtml, nextLink, parseApp, parseReview, plainText } from '../src/extractors/marketplace.js';

test('normalizes app keys and Marketplace URLs', () => {
  assert.equal(normalizeAppInput('Excalidraw-Whiteboard-Diagrams').key, 'Excalidraw-Whiteboard-Diagrams');
  assert.deepEqual(normalizeAppInput('https://marketplace.atlassian.com/apps/1219004/worklogs?tab=reviews'), { ref: 'id:1219004', key: null, id: '1219004', slug: 'worklogs' });
  assert.equal(normalizeAppInput('marketplace.atlassian.com/apps/6572').id, '6572');
  assert.equal(normalizeAppInput('https://marketplace.atlassian.com/rest/2/addons/com.example.app/reviews').key, 'com.example.app');
  for (const bad of ['', '..', 'https://example.com/apps/1', 'https://marketplace.atlassian.com.evil.test/apps/1', 'https://marketplace.atlassian.com/search?query=x']) {
    assert.equal(normalizeAppInput(bad), null);
  }
});

test('resolves only the requested ID from a listing page', () => {
  const html = [{ appKey: 'com.example.other', appId: '2' }, { appKey: 'com.example.app', appId: '1' }]
    .map((x) => JSON.stringify(x).replaceAll('"', String.fromCharCode(92) + '"')).join(' ');
  assert.equal(keyFromHtml(html, '1'), 'com.example.app');
  assert.equal(keyFromHtml(html, '3'), null);
});

test('follows only official API pagination links', () => {
  assert.equal(nextLink({ _links: { next: { href: '/rest/2/addons?offset=50' } } }), 'https://marketplace.atlassian.com/rest/2/addons?offset=50');
  assert.equal(nextLink({ _links: { next: { href: 'https://example.com/rest/2/addons' } } }), null);
  assert.equal(nextLink({ _links: { next: [{ href: '/search', type: 'text/html' }, { href: '/rest/2/addons?offset=1', type: 'application/json' }] } }), 'https://marketplace.atlassian.com/rest/2/addons?offset=1');
});

test('normalizes app data and pricing', () => {
  const app = parseApp({
    key: 'com.example.app',
    name: 'Example App',
    _links: { alternate: { href: '/apps/123/example-app' } },
    _embedded: { distribution: { totalUsers: -1, totalInstalls: 5 }, vendor: { name: 'Example Vendor' } },
  }, {
    versions: { cloud: { name: '1.0', paymentModel: 'atlassian', compatibilities: [{ application: 'jira' }] } },
    pricing: { cloud: { items: [
      { editionDescription: '10 users', amount: 0, unitCount: 10, monthsValid: 1, licenseType: 'COMMERCIAL' },
      { editionDescription: '15 users', amount: 12, unitCount: 15, monthsValid: 1, licenseType: 'COMMERCIAL' },
    ] } },
    reviewSummary: { count: 2, averageStars: 4.567, countPerRating: { 5: 1, 4: 1 } },
  });
  assert.equal(app.appId, '123');
  assert.equal(app.rating, 4.57);
  assert.equal(app.totalUsers, null);
  assert.equal(app.hasFreePlan, true);
  assert.equal(app.isFree, false);
  assert.equal(app.lowestPaidMonthlyPriceUsd, 12);
  assert.deepEqual(app.hosting, ['cloud']);
  assert.equal(parseApp({ key: 'x' }), null);

  const review = parseReview({ id: 'r1', stars: 4, date: '2025-01-15T12:00:00Z', review: 'Good', hosting: 'cloud', _embedded: { author: { name: 'Example User' }, response: { text: '<p>Thanks &amp; welcome</p>' } } }, app);
  assert.equal(review.developerReply, 'Thanks & welcome');
  assert.equal(JSON.stringify(review).includes('Example User'), false);
  assert.equal(plainText('<p>A<br>B</p>'), 'A\nB');
});

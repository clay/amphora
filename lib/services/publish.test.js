'use strict';

const _ = require('lodash'),
  sinon = require('sinon'),
  expect = require('chai').expect,
  filename = __filename.split('/').pop().split('.').shift(),
  lib = require(`./${filename}`),
  storage = require('../../test/fixtures/mocks/storage'),
  meta = require('./metadata');

describe(_.startCase(filename), function () {
  let sandbox,
    fakeSite,
    pubRule,
    modifyFn,
    db,
    fakeLog,
    rule1, rule2, rule3;

  function makeFakeSite() {
    pubRule  = sandbox.stub();
    modifyFn = sandbox.stub();

    fakeSite = {
      resolvePublishUrl: [
        pubRule
      ],
      modifyPublishedData: [
        modifyFn
      ]
    };
  }

  beforeEach(function () {
    sandbox = sinon.createSandbox();
    db = storage();
    rule1 = sandbox.stub();
    rule2 = sandbox.stub();
    rule3 = sandbox.stub();
    fakeLog  = sandbox.stub();
    sandbox.stub(meta, 'getMeta');

    lib.setLog(fakeLog);
    lib.setDb(db);
    makeFakeSite();
  });

  afterEach(function () {
    sandbox.restore();
  });

  describe('processPublishRules', function () {
    const fn = lib[this.title];

    it('does not process all rules once one resolves', function () {
      rule1.rejects(new Error(0));
      rule2.resolves('foo.com/bar/baz');

      const uri = 'http://example.com/uri@published';

      db.getMeta.resolves({ archived: false });

      return fn([ () => Promise.reject(new Error(0)), rule2, rule3 ], uri)
        .then(() => {
          sinon.assert.notCalled(rule3);
          sinon.assert.calledOnce(rule2);
        });
    });

    it('does not process if archived is true', function () {
      rule1.rejects(new Error(0));
      rule2.resolves('foo.com/bar/baz');

      const uri = 'http://example.com/uri@published';

      db.getMeta.resolves({ archived: true });

      return fn([ rule1, rule2, rule3 ], uri)
        .then(() => {
          sinon.assert.notCalled(rule1);
          sinon.assert.notCalled(rule2);
          sinon.assert.notCalled(rule3);
        });
    });
  });

  describe('validatePublishRules', function () {
    const fn = lib[this.title];

    it('logs all a warning if there are errors', function () {
      const errors = {
        0: 'some error',
        _checkForDynamicPage: 'a cool error'
      };

      return fn('someuri', {val: '', errors })
        .catch(err => {
          expect(err.status).to.equal(400);
          sinon.assert.calledWith(fakeLog, 'error', 'Error publishing page: someuri', {
            publishRuleErrors: errors
          });
        });
    });
  });

  describe('resolvePublishUrl', function () {
    it('only checks internal methods if no rules are supplied', function () {
      const fakeUrl = 'http://some.url',
        fakePage = {page: 'data', url: fakeUrl };

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.get.returns(Promise.resolve(JSON.stringify(fakePage)));
      meta.getMeta.returns(Promise.resolve({}));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, {})(_.cloneDeep(fakePage))
        .then(resp => expect(resp).to.eql({ data: fakePage, meta: { url: 'http://some.url', urlHistory: ['http://some.url'] }}));
    });

    it('executes a publish rule if one is provided', function () {
      const fakePage = {page: 'data'},
        fakeUrl = 'http://some.url';

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.get.returns(Promise.resolve(fakePage));
      meta.getMeta.returns(Promise.resolve({}));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(resp => {
          sinon.assert.calledOnce(pubRule);
          expect(resp).to.eql({ data: fakePage, meta: { url: fakeUrl, urlHistory: [fakeUrl] }});
        });
    });

    it('adds redirects if needed', function () {
      const fakeHistory = ['http://old.url', 'http://old2.url'],
        fakePage = {page: 'data'},
        fakeUrl = 'http://some.url';

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.get.returns(Promise.resolve('some/uri'));
      db.put.returns(Promise.resolve());
      meta.getMeta.returns(Promise.resolve({
        urlHistory: fakeHistory
      }));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(() => {
          sinon.assert.calledOnce(db.put);
        });
    });

    describe('when the page moves to a new url', function () {
      const pageUri = 'domain.com/_pages/foo',
        oldKey = 'domain.com/_uris/ZG9tYWluLmNvbS9vbGQuaHRtbA==', // domain.com/old.html
        newKey = 'domain.com/_uris/ZG9tYWluLmNvbS9uZXcuaHRtbA=='; // domain.com/new.html

      /**
       * Publish the page at domain.com/new.html after it was published at domain.com/old.html.
       * @returns {Promise}
       */
      function publishAtNewUrl() {
        pubRule.returns('http://domain.com/new.html');
        modifyFn.returnsArg(0);
        db.put.returns(Promise.resolve());
        meta.getMeta.returns(Promise.resolve({ urlHistory: ['http://domain.com/old.html'] }));
        db.getMeta.returns(Promise.resolve({ archived: false }));

        return lib.resolvePublishUrl(`${pageUri}@published`, {}, fakeSite)({page: 'data'});
      }

      it('redirects the old url while it still serves this page', function () {
        db.get.withArgs(oldKey).returns(Promise.resolve(pageUri));

        return publishAtNewUrl().then(resp => {
          sinon.assert.calledOnce(db.put);
          sinon.assert.calledWith(db.put, oldKey, newKey);
          expect(resp.meta.urlHistory).to.eql(['http://domain.com/old.html', 'http://domain.com/new.html']);
        });
      });

      it('redirects the old url when nothing is stored there', function () {
        const notFound = new Error('Key not found in database');

        notFound.name = 'NotFoundError';
        db.get.withArgs(oldKey).rejects(notFound);

        return publishAtNewUrl().then(() => {
          sinon.assert.calledWith(db.put, oldKey, newKey);
        });
      });

      it('does not redirect an old url that another page now serves', function () {
        db.get.withArgs(oldKey).returns(Promise.resolve('domain.com/_pages/bar'));

        return publishAtNewUrl().then(resp => {
          sinon.assert.notCalled(db.put);
          sinon.assert.calledWith(fakeLog, 'warn');
          expect(resp.meta.urlHistory).to.eql(['http://domain.com/old.html', 'http://domain.com/new.html']);
        });
      });

      it('does not replace a redirect another page left at the old url', function () {
        db.get.withArgs(oldKey).returns(Promise.resolve('domain.com/_uris/ZG9tYWluLmNvbS9vdGhlci5odG1s'));

        return publishAtNewUrl().then(() => {
          sinon.assert.notCalled(db.put);
        });
      });

      it('fails the publish when the old url cannot be read', function () {
        db.get.withArgs(oldKey).rejects(new Error('connection lost'));

        return publishAtNewUrl().then(
          () => { throw new Error('expected the publish to fail'); },
          err => {
            expect(err.message).to.equal('connection lost');
            sinon.assert.notCalled(db.put);
          }
        );
      });
    });

    it('does not rewrite the redirect when the page is republished at the same url', function () {
      // the redirect is written once, when the page moves, so one removed on purpose stays removed
      const fakeUrl = 'http://some.url',
        fakePage = {page: 'data'};

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.put.returns(Promise.resolve());
      meta.getMeta.returns(Promise.resolve({
        urlHistory: ['http://old.url', fakeUrl]
      }));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(() => {
          sinon.assert.notCalled(db.get);
          sinon.assert.notCalled(db.put);
        });
    });

    it('does not redirect an address to itself when only the way the url is written changed', function () {
      // the redirect is stored under the host and path, so http://some.url and http://some.url/ are one address,
      // and the database refuses a redirect from an address to itself, which would fail the publish
      const fakeUrl = 'http://some.url/',
        fakePage = {page: 'data'};

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.put.returns(Promise.resolve());
      meta.getMeta.returns(Promise.resolve({
        urlHistory: ['http://some.url']
      }));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(resp => {
          sinon.assert.notCalled(db.put);
          expect(resp).to.eql({ data: fakePage, meta: { url: fakeUrl, urlHistory: ['http://some.url', fakeUrl] }});
        });
    });

    it('does not redirect an address to itself when only the protocol changed', function () {
      const fakeUrl = 'https://some.url/foo',
        fakePage = {page: 'data'};

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.put.returns(Promise.resolve());
      meta.getMeta.returns(Promise.resolve({
        urlHistory: ['http://some.url/foo']
      }));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(() => {
          sinon.assert.notCalled(db.put);
        });
    });

    it('does not update history if the url is not new', function () {
      const fakeUrl = 'http://some.url',
        fakeHistory = ['http://old.url', fakeUrl],
        fakePage = {page: 'data'};

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      db.put.returns(Promise.resolve());
      meta.getMeta.returns(Promise.resolve({
        urlHistory: fakeHistory
      }));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(resp => {
          expect(resp).to.eql({ data: fakePage, meta: { url: fakeUrl, urlHistory: fakeHistory }});
        });
    });

    it('if the page data cannot be retrieved no history will be on the page', function () {
      const fakeUrl = 'http://some.url',
        fakePage = {page: 'data', url: fakeUrl};

      pubRule.returns(fakeUrl);
      modifyFn.returnsArg(0);
      meta.getMeta.returns(Promise.resolve({}));
      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', {}, fakeSite)(_.cloneDeep(fakePage))
        .then(resp => {
          expect(resp).to.eql({ data: fakePage, meta: { url: fakeUrl, urlHistory: [fakeUrl] }});
        });
    });

    it('allows for publishing a dynamic page', function () {
      const fakePage = {page: 'data', _dynamic: true},
        locals = {};

      db.getMeta.returns(Promise.resolve({ archived: false }));

      return lib.resolvePublishUrl('some/uri', locals, fakeSite)(_.cloneDeep(fakePage))
        .then(resp => {
          expect(resp.meta._dynamic).to.be.true;
          expect(locals.isDynamicPublishUrl).to.be.true;
        });
    });
  });

  describe('addToMeta', function () {
    const fn = lib[this.title];

    it('reduces through modifiers and assigns them to the meta', function () {
      const func = sandbox.stub().returns({});

      return fn({}, [func], 'someUri', {})
        .then(() => {
          sinon.assert.calledWith(func, 'someUri', {}, {});
        });
    });
  });

  describe('_checkForUrlProperty', function () {
    const fn = lib[this.title];

    it('rejects when no url or customUrl are defined', function () {
      return fn('a/uri', {})
        .catch(function (e) {
          expect(e.message).to.equal('Page does not have a `url` or `customUrl` property set');
        });
    });

    it('returns a customUrl if one is defined', function () {
      return fn('a/uri', {customUrl: 'cool/url'})
        .then(function (resp) {
          expect(resp).to.equal('cool/url');
        });
    });

    it('returns a url value if one is defined and custom url is not', function () {
      return fn('a/uri', {url: 'cool/url'})
        .then(function (resp) {
          expect(resp).to.equal('cool/url');
        });
    });
  });

  describe('_checkForDynamicPage', function () {
    const fn = lib[this.title];

    it('rejects if _dynamic is not defined', function () {
      return fn('some/_pages/uri', {})
        .catch(err => {
          expect(err.message).to.eql('Page is not dynamic and requires a url');
        });
    });

    it('rejects if _dynamic is not a boolean defined', function () {
      return fn('some/_pages/uri', {_dynamic: 'true'})
        .catch(err => {
          expect(err.message).to.eql('Page is not dynamic and requires a url');
        });
    });

    it('resolves true when _dynamic is a truthy boolean', function () {
      return fn('some/_pages/uri', {_dynamic: true})
        .then(resp => {
          expect(typeof resp).to.equal('boolean');
          expect(resp).to.be.true;
        });
    });
  });

  describe('_checkForArchived', function () {
    const fn = lib[this.title];

    it('rejects with an error object if the meta.archived property is true', function () {
      const uri = 'http://example.com/uri@published';

      db.getMeta.returns(Promise.resolve({ archived: true }));

      return fn(uri)
        .catch(err => {
          const expectedErr = { val:'', errors: { _checkForArchived: 'The page is archived and cannot be published' } };

          expect(err).to.eql(expectedErr);
        });
    });

    it('resolves with an empty error object if the meta.archived property is false', function () {
      const uri = 'http://example.com/uri@published';

      db.getMeta.returns(Promise.resolve({ archived: false }));

      return fn(uri)
        .then(resp => expect(resp).to.eql({ val:'', errors: {} }));
    });
  });
});

import {
  Database,
  createLogger,
  ErrorCode,
  Memory,
  RESOURCE_AUTH,
  RESOURCE_MODEL_TYPE,
  RESOURCE_POLICY_TYPE,
  RESOURCE_ROUTES_TYPE,
  RESOURCE_SERVICE_TYPE,
  RESOURCE_TYPE
} from '@appweaver/common';
import { context } from '../../context/context';
import {
  define,
  inject,
  injectAll,
  injectAllWhere,
  injectCreated,
  injectDatabaseClient,
  injectModel,
  injectPolicy,
  injectRoutes,
  injectService,
  loadProvider
} from '../../context/dependency-injection';
import { resetContext } from '../fixtures/context-fixture';

const logger = createLogger('app');

const model = (name: string, auth: boolean = false) =>
  ({
    name,
    config: { name },
    [RESOURCE_TYPE]: RESOURCE_MODEL_TYPE,
    [RESOURCE_AUTH]: auth
  }) as any;

const service = (name: string) =>
  ({
    modelName: name,
    [RESOURCE_TYPE]: RESOURCE_SERVICE_TYPE
  }) as any;

const routes = (name: string) =>
  ({
    name,
    [RESOURCE_TYPE]: RESOURCE_ROUTES_TYPE
  }) as any;

const policy = (name: string) =>
  ({
    name,
    [RESOURCE_TYPE]: RESOURCE_POLICY_TYPE
  }) as any;

describe('dependency-injection', () => {
  beforeEach(() => {
    resetContext();
    jest.restoreAllMocks();
  });

  afterAll(() => {
    resetContext();
  });

  describe('define', () => {
    test('registers a plain value under its explicit name', () => {
      define({ url: 'localhost' }, 'DatabaseConfig');

      expect(context.definitions).toEqual([
        { name: 'DatabaseConfig', value: { url: 'localhost' } }
      ]);
    });

    test.each([0, false, '', 0n])(
      'detects a taken name holding the falsy value %p',
      (value) => {
        const warn = jest.spyOn(logger, 'warn').mockImplementation();
        define(value, 'Setting');

        expect(() => define(1, 'Setting', 'fail')).toThrow(
          expect.objectContaining({
            code: ErrorCode.ContextDefinitionDuplicate
          })
        );
        define(1, 'Setting');
        define(1, 'Setting', 'default');

        expect(injectAll('Setting')).toEqual([value]);
        expect(warn).toHaveBeenCalledTimes(1);

        define(1, 'Setting', 'override');
        expect(inject<number>('Setting')).toBe(1);
        warn.mockRestore();
      }
    );

    test('registers a value under a symbol name', () => {
      const token = Symbol('Token');

      define({ value: 1 }, token);

      expect(context.definitions[0].name).toBe(token);
    });

    test('infers the name from the class when no name is given', () => {
      class MailerService {}

      define(new MailerService());

      expect(context.definitions[0].name).toBe('MailerService');
    });

    test('infers the name from a constructor definition', () => {
      class MailerService {}

      define(MailerService);

      expect(context.definitions[0].name).toBe('MailerService');
    });

    test('uses the class of the nameOrClass argument as the name', () => {
      abstract class Mailer {}
      class SmtpMailer extends Mailer {}

      define(new SmtpMailer(), Mailer);

      expect(context.definitions[0].name).toBe('Mailer');
    });

    test('registers resource models, services, routes and policies separately', () => {
      define(model('Post'));
      define(service('Post'), 'Post');
      define(routes('Post'), 'Post');
      define(policy('Post'), 'Post');

      expect(context.resource.models.has('Post')).toBe(true);
      expect(context.resource.services.has('Post')).toBe(true);
      expect(context.resource.routes.has('Post')).toBe(true);
      expect(context.resource.policies.has('Post')).toBe(true);
      expect(context.definitions).toHaveLength(0);
    });

    test('keeps the first definition and warns in the default ignore mode', () => {
      define({ value: 'first' }, 'Config');
      define({ value: 'second' }, 'Config');

      expect(context.definitions).toHaveLength(1);
      expect(inject('Config')).toEqual({ value: 'first' });
    });

    test('replaces the existing definition in override mode', () => {
      define({ value: 'first' }, 'Config');
      define({ value: 'second' }, 'Config', 'override');

      expect(context.definitions).toHaveLength(1);
      expect(inject('Config')).toEqual({ value: 'second' });
    });

    test('keeps both definitions in append mode', () => {
      define({ value: 'first' }, 'Config', 'append');
      define({ value: 'second' }, 'Config', 'append');

      expect(context.definitions).toHaveLength(2);
      expect(injectAll('Config')).toEqual([
        { value: 'first' },
        { value: 'second' }
      ]);
    });

    test('throws for a duplicated definition in fail mode', () => {
      define({ value: 'first' }, 'Config');

      expect(() => define({ value: 'second' }, 'Config', 'fail')).toThrow(
        `Definition 'Config' is already present in the application context.`
      );
    });

    test('replaces a default with a later definition of any mode', () => {
      define({ value: 'module' }, 'Config', 'default');
      define({ value: 'app' }, 'Config');

      expect(inject('Config')).toEqual({ value: 'app' });
      expect(context.definitions).toHaveLength(1);
    });

    test('keeps an existing definition silently in default mode', () => {
      define({ value: 'app' }, 'Config');
      define({ value: 'module' }, 'Config', 'default');

      expect(inject('Config')).toEqual({ value: 'app' });
    });

    test('appends beside a default in append mode', () => {
      define({ value: 'module' }, 'Config', 'default');
      define({ value: 'app' }, 'Config', 'append');

      expect(injectAll('Config')).toHaveLength(2);
    });

    test('overrides an existing resource model', () => {
      const updated = model('Post');
      define(model('Post'));
      define(updated, undefined, 'override');

      expect(context.resource.models.get('Post')).toBe(updated);
    });
  });

  describe('inject', () => {
    test('returns the primitive values defined under a name, the falsy ones included', () => {
      // Type-checked by `npm run test:typecheck`: a primitive is a definition value
      define('https://api.example.com', 'ApiBaseUrl');
      define(0, 'RetryCount');
      define('', 'Prefix');
      define(false, 'FeatureOn');
      define(10n, 'MaxBytes');

      expect(inject<string>('ApiBaseUrl')).toBe('https://api.example.com');
      expect(inject<number>('RetryCount')).toBe(0);
      expect(inject<string>('Prefix')).toBe('');
      expect(inject<boolean>('FeatureOn')).toBe(false);
      expect(inject<bigint>('MaxBytes')).toBe(10n);
      expect(injectCreated<number>('RetryCount')).toBe(0);
      expect(injectAll<number>('RetryCount')).toEqual([0]);
    });

    test('fails for classes injecting each other while they are created', () => {
      class First {
        public readonly second: unknown = inject(Second);
      }
      class Second {
        public readonly first: unknown = inject(First);
      }
      define(First);
      define(Second);

      expect(() => inject(First)).toThrow(
        "Definition 'First' is injected while it is created, a circular injection: First -> Second -> First"
      );
      // Nothing is left half created, so the definitions still resolve once the cycle is broken
      define({ name: 'stub' }, Second, 'override');
      expect(inject(First)).toBeInstanceOf(First);
    });

    test('fails for a class injecting itself', () => {
      class Itself {
        public readonly self: unknown = inject(Itself);
      }
      define(Itself);

      expect(() => inject(Itself)).toThrow(
        'circular injection: Itself -> Itself'
      );
    });

    test('resolves a definition by name', () => {
      define({ port: 5000 }, 'ServerConfig');

      expect(inject('ServerConfig')).toEqual({ port: 5000 });
    });

    test('resolves a definition by class', () => {
      class Mailer {}
      const instance = new Mailer();
      define(instance);

      expect(inject(Mailer)).toBe(instance);
    });

    test('resolves a definition by symbol', () => {
      const token = Symbol('Token');
      const value = { secret: 'value' };
      define(value, token);

      expect(inject(token)).toBe(value);
    });

    test('instantiates a registered class on first injection', () => {
      class Counter {
        public value = 1;
      }
      define(Counter);

      const instance = inject<Counter>('Counter');

      expect(instance).toBeInstanceOf(Counter);
      expect(instance.value).toBe(1);
    });

    test('returns the same instance on subsequent injections', () => {
      class Counter {}
      define(Counter);

      expect(inject('Counter')).toBe(inject('Counter'));
    });

    test('resolves resource definitions by naming convention', () => {
      define(model('Post'));
      define(service('Post'), 'Post');
      define(routes('Post'), 'Post');
      define(policy('Post'), 'Post');

      expect(inject('PostModel')).toBe(context.resource.models.get('Post'));
      expect(inject('PostService')).toBe(context.resource.services.get('Post'));
      expect(inject('PostRoutes')).toBe(context.resource.routes.get('Post'));
      expect(inject('PostPolicy')).toBe(context.resource.policies.get('Post'));
    });

    test('resolves a plain definition whose name ends with a resource suffix', () => {
      const payments = { charge: jest.fn() };
      define(payments, 'PaymentService');

      expect(inject('PaymentService')).toBe(payments);
    });

    test('prefers a plain definition over a resource of the same suffixed name', () => {
      const custom = { custom: true };
      define(service('Post'), 'Post');
      define(custom, 'PostService');

      expect(inject('PostService')).toBe(custom);
    });

    test('throws for a missing required definition', () => {
      expect(() => inject('Missing')).toThrow(
        `Definition 'Missing' is not defined in the application context`
      );
    });

    test('returns undefined for a missing optional definition', () => {
      expect(inject('Missing', false)).toBeUndefined();
    });
  });

  describe('injectAll', () => {
    test('returns every definition registered under the name', () => {
      define({ id: 1 }, 'Plugin', 'append');
      define({ id: 2 }, 'Plugin', 'append');

      expect(injectAll('Plugin')).toEqual([{ id: 1 }, { id: 2 }]);
    });

    test('returns an empty array when nothing matches', () => {
      expect(injectAll('Plugin')).toEqual([]);
    });

    test('instantiates registered classes', () => {
      class PluginA {}
      define(PluginA, 'Plugin', 'append');

      const [instance] = injectAll('Plugin');

      expect(instance).toBeInstanceOf(PluginA);
    });

    test('keeps a single instance of every class registered under the name', () => {
      class PluginA {}
      class PluginB {}
      define(PluginA, 'Plugin', 'append');
      define(PluginB, 'Plugin', 'append');

      const first = injectAll('Plugin');
      const second = injectAll('Plugin');

      expect(first[0]).toBeInstanceOf(PluginA);
      expect(first[1]).toBeInstanceOf(PluginB);
      expect(second[0]).toBe(first[0]);
      expect(second[1]).toBe(first[1]);
    });

    test('keeps one instance per name for a class registered under two names', () => {
      class Shared {}
      define(Shared, 'A');
      define(Shared, 'B');

      const a = inject('A');
      const b = inject('B');

      expect(a).not.toBe(b);
      expect(inject('A')).toBe(a);
      expect(inject('B')).toBe(b);
    });
  });

  describe('injectAllWhere', () => {
    test('returns definitions matching the search function', () => {
      define({ enabled: true }, 'A', 'append');
      define({ enabled: false }, 'B', 'append');

      const enabled = injectAllWhere<{ enabled: boolean }>(
        (def) => (def.value as any).enabled
      );

      expect(enabled).toEqual([{ enabled: true }]);
    });

    test('supports filtering by definition name', () => {
      define({ id: 1 }, 'Health', 'append');
      define({ id: 2 }, 'Other', 'append');

      expect(injectAllWhere((def) => def.name === 'Health')).toEqual([
        { id: 1 }
      ]);
    });
  });

  describe('injectModel', () => {
    test('returns the registered model', () => {
      const post = model('Post');
      define(post);

      expect(injectModel('Post')).toBe(post);
    });

    test('throws for a missing required model', () => {
      expect(() => injectModel('Post')).toThrow(
        `Model 'Post' is not defined in the application context`
      );
    });

    test('returns undefined for a missing optional model', () => {
      expect(injectModel('Post', false)).toBeUndefined();
    });
  });

  describe('injectService', () => {
    test('returns the registered service', () => {
      const postService = service('Post');
      define(postService, 'Post');

      expect(injectService('Post')).toBe(postService);
    });

    test('instantiates a service class registered for the model', () => {
      class PostService {
        public readonly modelName = 'Post';
      }
      (PostService as any)[RESOURCE_TYPE] = RESOURCE_SERVICE_TYPE;
      define(PostService, 'Post');

      expect(injectService('Post')).toBeInstanceOf(PostService);
    });

    test('throws for a missing required service', () => {
      expect(() => injectService('Post')).toThrow(
        `Service for model 'Post' is not defined in the application context`
      );
    });

    test('returns undefined for a missing optional service', () => {
      expect(injectService('Post', false)).toBeUndefined();
    });
  });

  describe('injectRoutes', () => {
    test('returns the registered routes', () => {
      const postRoutes = routes('Post');
      define(postRoutes, 'Post');

      expect(injectRoutes('Post')).toBe(postRoutes);
    });

    test('throws for missing required routes', () => {
      expect(() => injectRoutes('Post')).toThrow(
        `Routes for model 'Post' are not defined in the application context`
      );
    });

    test('returns undefined for missing optional routes', () => {
      expect(injectRoutes('Post', false)).toBeUndefined();
    });
  });

  describe('injectPolicy', () => {
    test('returns the registered policy', () => {
      const postPolicy = policy('Post');
      define(postPolicy, 'Post');

      expect(injectPolicy('Post')).toBe(postPolicy);
    });

    test('throws for a missing required policy', () => {
      expect(() => injectPolicy('Post')).toThrow(
        `Policy for model 'Post' is not defined in the application context`
      );
    });

    test('returns undefined for a missing optional policy', () => {
      expect(injectPolicy('Post', false)).toBeUndefined();
    });
  });

  describe('injectDatabaseClient', () => {
    const database = (client: object) => ({ client: () => client }) as any;

    test('is created before the database is defined', () => {
      expect(() => injectDatabaseClient()).not.toThrow();
    });

    test('reads the members of the defined database client', () => {
      const db = injectDatabaseClient<{ user: object }>();
      const user = { findMany: jest.fn() };
      define(database({ user }), Database);

      expect(db.user).toBe(user);
    });

    test('resolves the database on every access', () => {
      const db = injectDatabaseClient<{ name: string }>();

      define(database({ name: 'first' }), Database);
      expect(db.name).toBe('first');

      resetContext();
      define(database({ name: 'second' }), Database);
      expect(db.name).toBe('second');
    });

    test('binds the client methods to the client', () => {
      const client = {
        url: 'file:test.db',
        $connect() {
          return this.url;
        }
      };
      define(database(client), Database);

      const { $connect } = injectDatabaseClient<typeof client>();

      expect($connect()).toBe('file:test.db');
    });

    test('throws on access when the database is not defined', () => {
      const db = injectDatabaseClient<{ user: object }>();

      expect(() => db.user).toThrow(
        `Definition 'Database' is not defined in the application context`
      );
    });
  });

  describe('loadProvider', () => {
    const hasDefinition = (name: string) =>
      context.definitions.some((def) => def.name === name);

    test('defines the loaded module and reports it as loaded', () => {
      expect(loadProvider(__dirname, '../../memory/in-memory', Memory)).toBe(
        true
      );
      expect(hasDefinition('Memory')).toBe(true);
    });

    test('warns and reports a missing optional module as not loaded', () => {
      const warnSpy = jest
        .spyOn(logger, 'warn')
        .mockImplementation(() => undefined);

      expect(
        loadProvider(__dirname, '../../memory/missing', Memory, false)
      ).toBe(false);
      expect(hasDefinition('Memory')).toBe(false);
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });

    test('throws for a missing required module', () => {
      jest.spyOn(logger, 'error').mockImplementation(() => undefined);

      expect(() =>
        loadProvider(__dirname, '../../memory/missing', Memory)
      ).toThrow();
    });
  });
});

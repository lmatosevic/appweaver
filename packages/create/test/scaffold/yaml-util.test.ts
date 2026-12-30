import { parseYamlDocument } from '../../scaffold/yaml-util';

describe('yaml-util', () => {
  describe('parseYamlDocument', () => {
    let stream: string | undefined;

    beforeEach(() => {
      stream = process.env.LOG_STREAM;
    });

    afterEach(() => {
      if (stream === undefined) {
        delete process.env.LOG_STREAM;
      } else {
        process.env.LOG_STREAM = stream;
      }
      jest.restoreAllMocks();
    });

    test('parses a document keeping its comments', () => {
      const doc = parseYamlDocument('# The services\nservices:\n  app: {}\n');

      expect(doc.errors).toEqual([]);
      expect(doc.toJS()).toEqual({ services: { app: {} } });
      expect(doc.toString()).toContain('# The services');
    });

    test('passes the options to the parser', () => {
      const content = 'base: &base\n  a: 1\napp:\n  <<: *base\n';

      expect(parseYamlDocument(content, { merge: true }).toJS().app).toEqual({
        a: 1
      });
    });

    test('holds the errors of a malformed document', () => {
      expect(parseYamlDocument('services: [1').errors).toHaveLength(1);
    });

    // The yaml library takes LOG_STREAM, the stream of the framework logs, for its own debug switch
    test('does not print the tokens with LOG_STREAM set, and keeps it', () => {
      const dir = jest.spyOn(console, 'dir').mockImplementation();
      process.env.LOG_STREAM = 'stderr';

      expect(parseYamlDocument('services:\n  app: {}\n').toJS()).toEqual({
        services: { app: {} }
      });
      expect(dir).not.toHaveBeenCalled();
      expect(process.env.LOG_STREAM).toBe('stderr');
    });

    test('leaves LOG_STREAM unset when it was', () => {
      delete process.env.LOG_STREAM;

      parseYamlDocument('services: {}\n');

      expect('LOG_STREAM' in process.env).toBe(false);
    });
  });
});

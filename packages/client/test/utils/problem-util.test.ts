import { inlineResponseErrorCodes } from '../../utils/problem-util';

describe('problem-util', () => {
  describe('inlineResponseErrorCodes', () => {
    test('rewrites the narrowed codes of a response into string constants', () => {
      const schema: any = {
        paths: {
          '/posts/{id}': {
            get: {
              responses: {
                404: {
                  content: {
                    'application/problem+json': {
                      schema: {
                        allOf: [
                          { $ref: '#/components/schemas/def-0' },
                          {
                            type: 'object',
                            properties: {
                              code: { type: 'string', enum: ['A', 'B'] }
                            }
                          }
                        ]
                      }
                    }
                  }
                }
              }
            }
          }
        }
      };

      inlineResponseErrorCodes(schema);

      const media =
        schema.paths['/posts/{id}'].get.responses[404].content[
          'application/problem+json'
        ];
      expect(media.schema.allOf[1].properties.code).toEqual({
        anyOf: [
          { type: 'string', const: 'A' },
          { type: 'string', const: 'B' }
        ]
      });
    });

    test('rewrites the codes of the shared responses', () => {
      const schema: any = {
        components: {
          responses: {
            NotFoundError: {
              content: {
                'application/problem+json': {
                  schema: {
                    allOf: [
                      { $ref: '#/components/schemas/def-0' },
                      { properties: { code: { enum: ['A'] } } }
                    ]
                  }
                }
              }
            }
          }
        }
      };

      inlineResponseErrorCodes(schema);

      expect(
        schema.components.responses.NotFoundError.content[
          'application/problem+json'
        ].schema.allOf[1].properties.code
      ).toEqual({ anyOf: [{ type: 'string', const: 'A' }] });
    });

    test('leaves the other responses as they are', () => {
      const response = {
        content: { 'application/json': { schema: { type: 'object' } } }
      };
      const schema: any = {
        paths: { '/posts': { get: { responses: { 200: response } } } }
      };

      inlineResponseErrorCodes(schema);

      expect(schema.paths['/posts'].get.responses[200]).toEqual({
        content: { 'application/json': { schema: { type: 'object' } } }
      });
    });
  });
});

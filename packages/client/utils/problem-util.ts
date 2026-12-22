import { OpenApiDocument } from '../types';

/**
 * Rewrites the error codes every error response of an Appweaver schema narrows the problem
 * details to into a union of string literals, so each response types its codes inline instead
 * of declaring an enum of its own. The responses the operations share live in
 * `components.responses`, and narrow the codes in the second part of an `allOf`:
 *
 * ```json
 * { "allOf": [{ "$ref": "#/components/schemas/def-1" }, { "properties": { "code": { "enum": ["RESOURCE_NOT_FOUND"] } } }] }
 * ```
 *
 * @param {OpenApiDocument} schema The schema to rewrite in place.
 */
export function inlineResponseErrorCodes(schema: OpenApiDocument): void {
  const responses = [
    ...Object.values<any>(schema.components?.responses ?? {}),
    ...Object.values<any>(schema.paths ?? {}).flatMap((pathItem) =>
      Object.values<any>(pathItem ?? {}).flatMap((operation) =>
        Object.values<any>(operation?.responses ?? {})
      )
    )
  ];

  for (const response of responses) {
    for (const media of Object.values<any>(response?.content ?? {})) {
      for (const part of media?.schema?.allOf ?? []) {
        const code = part?.properties?.code;
        if (Array.isArray(code?.enum)) {
          part.properties.code = {
            anyOf: code.enum.map((value: string) => ({
              type: 'string',
              const: value
            }))
          };
        }
      }
    }
  }
}

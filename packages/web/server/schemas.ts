import fastifyPlugin from 'fastify-plugin';
import { TObject } from 'typebox';
import {
  MODEL,
  Model,
  resourceModelProps,
  SchemaNode,
  schemaNode,
  withViews
} from '@appweaver/common';
import { context } from '@appweaver/core/internal';
import { injectAll } from '@appweaver/core';
import { PROBLEM_DETAILS_SCHEMA_NAME, problemDetailsSchema } from '../errors';
import { Server } from '../types/server';

export default fastifyPlugin((server: Server) => {
  const usedSchemas = new Set<SchemaNode>();

  // Add all resource models schemas
  for (const model of withViews(context.resource.models.values())) {
    for (const [suffix, property] of Object.entries(resourceModelProps)) {
      const modelName = `${model.name}${suffix}`;
      const modelSchema = schemaNode(model[property]).$defs[modelName];
      usedSchemas.add(modelSchema);
    }
  }

  // Add additional schemas for registered models
  const models = injectAll<Model>(MODEL);
  for (const model of models) {
    // Registered with the application error codes defined by now, i.e. when
    // the modules of the application were loaded
    const schema =
      model.name === PROBLEM_DETAILS_SCHEMA_NAME
        ? problemDetailsSchema()
        : model.schema;
    usedSchemas.add({ ...schema, $id: model.name });
  }

  // Add used schemas to the server instance
  for (const schema of usedSchemas.values()) {
    if (schema.$id && !server.getSchema(schema.$id)) {
      server.addSchema({ ...schema });
    }
  }
});

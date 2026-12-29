# Resources

Resources are the core building blocks of an Appweaver application. There are four resource types: **model**,
**service**, **routes**, and **policy**. A service depends on the model, routes on the service, and a policy only on the
model. Each resource type is created using a corresponding factory function and autoloaded from `src/resources/*/` on
application start. Source directory and resources pattern could be changed with `APP_SOURCE_PATH` and
`RESOURCE_{MODEL,SERVICE,...}_PATTERN` config variables.

- A **model** is always required.
- A **service** requires a model.
- The **Routes** require a service.
- A **policy** is optional and independent of the chain.

---

## createModel

Creates a resource model definition. The model defines database fields, relations, files, virtual fields, DTOs for CRUD
operations, and index configuration. It is used to generate Prisma schema, TypeScript types, and route request/response
schemas.

```ts
import { createModel } from '@appweaver/data';

export default createModel({
  name: 'Product'
  // ... configuration
});
```

### Configuration

```ts
function createModel(
  config: ResourceModelConfig,
  options?: { override?: boolean } // override: replace the one defined for the model (default: false)
) {}
```

| Property           | Type                           | Required | Default               | Description                                                                                                                          |
| ------------------ | ------------------------------ | -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `name`             | string                         | yes      | -                     | Model name (PascalCase). Used as database table name and type name.                                                                  |
| `tableName`        | string                         | no       | (model name)          | Custom database table name override.                                                                                                 |
| `generateTypes`    | boolean                        | no       | `true`                | Generate TypeScript types for this model.                                                                                            |
| `generateDbSchema` | boolean                        | no       | `true`                | Generate Prisma schema for this model.                                                                                               |
| `id`               | IdField                        | no       | Autoincrement integer | ID field configuration.                                                                                                              |
| `audit`            | AuditFields                    | no       | All included          | Audit timestamps and creator tracking fields.                                                                                        |
| `scalars`          | Record\<string, ScalarField>   | no       | -                     | Scalar fields (database columns).                                                                                                    |
| `relations`        | Record\<string, RelationField> | no       | -                     | Relations to other models.                                                                                                           |
| `files`            | Record\<string, FileField>     | no       | -                     | File upload fields.                                                                                                                  |
| `virtual`          | Record\<string, VirtualField>  | no       | -                     | Computed/virtual fields not stored in database.                                                                                      |
| `read`             | OperationConfig                | no       | -                     | Pick/omit fields for the read DTO.                                                                                                   |
| `create`           | OperationConfig                | no       | -                     | Pick/omit fields for the create DTO.                                                                                                 |
| `update`           | UpdateOperationConfig          | no       | -                     | Pick/omit fields for the update and replace DTOs (PATCH and PUT), and the `operations` of numeric fields (`increment`, `decrement`). |
| `export`           | Record\<string, ExportField>   | no       | -                     | CSV export field configuration.                                                                                                      |
| `index`            | string[] \| string[][]         | no       | -                     | Database index definitions (`-field` desc, `+field` asc).                                                                            |
| `unique`           | string[] \| string[][]         | no       | -                     | Composite unique constraints, in the same shape as `index`.                                                                          |
| `softDelete`       | boolean \| `{ purgeAfter }`    | no       | `false`               | Mark deleted records instead of removing them, `purgeAfter` (a duration) removing them once deleted for it.                          |
| `tenant`           | boolean                        | no       | -                     | With `tenancy.enabled`: whether its records belong to a tenant ([security.md](./security.md#multitenancy)).                          |

The spatial fields are described in [spatial.md](./spatial.md#declaring-spatial-fields), the `series` fields and
`seriesOptions` in [timeseries.md](./timeseries.md#declaring-series-fields).

### ID field

```ts
const config = {
  // Integer ID with autoincrement (default)
  id: {
    type: 'int',
    generator: 'autoincrement()'
  },

  // String ID with generator
  id: {
    type: 'string',
    generator: 'uuid()'
  }
};
```

| Property    | Type                                                                                          | Default                                       | Description                                          |
| ----------- | --------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------- |
| `type`      | `'string'` \| `'int'` \| `'bigInt'`                                                           | `'int'`                                       | ID field data type.                                  |
| `generator` | `'uuid()'` \| `'uuid(7)'` \| `'cuid()'` \| `'cuid(2)'` \| `'nanoid()'` \| `'autoincrement()'` | `'autoincrement()'` (`'uuid()'` for `string`) | Value generator. String types use UUID/CUID/Nano ID. |

Declaring only a string generator (i.e. `{ generator: 'cuid()' }`) infers the `'string'` type.

#### String IDs

String IDs are generated on creation like auto-incrementing integers, so no value is sent. Both ID types can be mixed
across models in the same project, and the choice flows through everywhere the primary key appears:

| Where                          | Integer ID               | String ID                               |
| ------------------------------ | ------------------------ | --------------------------------------- |
| Prisma column                  | `id Int @id`             | `id String @id`                         |
| Generated TypeScript type      | `id: number`             | `id: string`                            |
| Route path parameter           | `GET /posts/{id}` number | `GET /comments/{id}` string             |
| Foreign key on a related model | `authorId Int`           | `pinnedCommentId String`                |
| Relation input                 | `{ author: 12 }`         | `{ pinnedComment: 'k4pcxi0t5vs8rl65' }` |
| `createdById` audit column     | `Int?`                   | `String?` (follows the auth model)      |
| Service methods                | `find(12)`               | `find('k4pcxi0t5vs8rl65')`              |

#### Generated column types

Generated string columns are sized after the value they hold, on the primary key, the foreign keys referencing it, and
any string scalar with a `defaultGenerator`. SQLite keeps the plain column.

| Generator           | PostgreSQL        | MySQL             | SQL Server             |
| ------------------- | ----------------- | ----------------- | ---------------------- |
| `uuid()`, `uuid(7)` | `@db.Uuid`        | `@db.Char(36)`    | `@db.UniqueIdentifier` |
| `cuid()`            | `@db.VarChar(25)` | `@db.VarChar(25)` | `@db.VarChar(25)`      |
| `cuid(2)`           | `@db.VarChar(24)` | `@db.VarChar(24)` | `@db.VarChar(24)`      |
| `nanoid()`          | `@db.VarChar(21)` | `@db.VarChar(21)` | `@db.VarChar(21)`      |

The generator width wins over an explicit `maxLength`, which only bounds what the API accepts.

Service and hook signatures take `ResourceId` (`number | string`), so they work with either ID type:

```ts
import { ResourceId } from '@appweaver/common';

export default createService({
  modelName: 'Comment',
  beforeFind: (id: ResourceId) => console.log('Finding comment', id)
});
```

The `resourceId` column of the built-in `File` model stores the owning record ID as text, so files attach to resources
with either ID type.

> Changing the ID type of the existing model rewrites its primary key column and every foreign key pointing at it. Run
> `weaver generate` then `weaver migration new <name>`, and treat it as destructive on a populated database.

### Audit fields

It is recommended to always use all audit fields for all resource models, unless specified otherwise. In the usual
scenario audit should be left out (including all fields by default).

```ts
const config = {
  // By default all audit fields are included
  audit: {
    createdAt: true,
    updatedAt: true,
    createdById: true
  }
};
```

| Property      | Type    | Default | Description                                     |
| ------------- | ------- | ------- | ----------------------------------------------- |
| `createdAt`   | boolean | `true`  | Add `createdAt` timestamp field.                |
| `updatedAt`   | boolean | `true`  | Add `updatedAt` timestamp field.                |
| `createdById` | boolean | `true`  | Add `createdById` foreign key to the auth user. |

### Soft delete

A model with `softDelete` enabled keeps its deleted records in the database instead of removing them. The delete marks
the record with two extra columns. They are hidden fields: typed on the full generated model type (i.e. `Post`), so
server code can read them, but never part of any API request or response, nor of the OpenAPI document:

| Column        | Type                | Description                                                            |
| ------------- | ------------------- | ---------------------------------------------------------------------- |
| `deletedAt`   | `DateTime?`         | When the record was deleted, `null` for a live record.                 |
| `deletedById` | auth model id (`?`) | The user who deleted the record. Only added when an auth model exists. |

`deletedById` is indexed like any other foreign key, but `deletedAt` is not. Every read filters on `deletedAt IS NULL`,
so add the column to the indexes matching the queries of the model where it helps, i.e.
`index: [['deletedAt', '-createdAt', 'id']]` for the default listing.

```ts
const config = {
  softDelete: true
};
```

The stored files of a soft deleted record are **kept** by default, so a manual restore loses nothing, while a record
removed from the database loses them by default. Each file field decides for itself with `onResourceSoftDeleted` and
`onResourceDeleted` (see [File fields](#file-fields)). A kept file is never served again, see
[Files of deleted resources](./storage.md#deleting-all-files-on-resource-deletion).

```ts
const config = {
  softDelete: true,
  files: {
    avatar: {}, // kept on soft delete, removed on a database delete
    idScan: { onResourceSoftDeleted: 'delete' } // removed on both
  }
};
```

Soft deleted records are hidden from every read, so for API users a soft delete is indistinguishable from a real one:

- `find`, `update` and `delete` respond with 404, `query`, `aggregate` and `export` leave the record out.
- List relations and relation counts skip it, a single relation pointing at it reads as `null`.
- Relation filters never match through it: `_some`, `_none`, `_every` and `_exists` only consider live records, and a
  `null` filter on a single relation matches a deleted related record.
- Connecting or inline updating it through a relation input is rejected with 400.
- Its files are served as missing, whether they were kept or removed.

Restoring a record, or reading the deleted ones, is not part of the API: set `deletedAt` and `deletedById` back to
`null` in the database, on the record, on the records soft deleted with it and on the `File` rows of its kept files,
which all share the same `deletedAt` value. Unique values of a deleted record stay taken until the row is removed.

The delete follows the `onDelete` action of every relation referencing the record, mirroring a database delete:

| `onDelete` of the referencing relation        | On soft delete                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `cascade`                                     | The referencing records are soft deleted with the same `deletedAt`, level by level.         |
| `restrict`, `noAction` (default if required)  | The delete fails with `RESOURCE_DELETE_RESTRICTED` (409) while a live record references it. |
| `setNull`, `setDefault` (default if optional) | The reference is kept, so a manual restore brings the link back.                            |

A soft delete never runs the database cascade, so every model a soft deleted model cascades into must enable
`softDelete` too. The application refuses to start and `weaver generate` fails otherwise:

```
Model 'Comment' must enable 'softDelete', since its relation 'Comment.post' cascades on delete from the soft deleted model 'Post'.
```

The framework owned `ApiKey` and `ConnectedAccount` models cascade from the auth model, so they enable `softDelete`
automatically when the auth model does.

After enabling `softDelete` on a model, regenerate the schema and create a migration (`weaver generate`, then
`weaver migration new <name>`).

### Scalar field types

All scalar fields share these common properties:

| Property            | Type                        | Default | Description                                                                                                                  |
| ------------------- | --------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `required`          | boolean                     | `true`  | Whether the field is required.                                                                                               |
| `unique`            | boolean                     | `false` | Add a unique constraint.                                                                                                     |
| `hidden`            | boolean                     | `false` | Hide from API output (e.g. password hashes).                                                                                 |
| `redact`            | boolean                     | `false` | Keep the values out of the audit log, a change recorded as `[Redacted]` (hidden fields always are, see `audit.md`).          |
| `default`           | varies                      | -       | Default static value.                                                                                                        |
| `defaultGenerator`  | string                      | -       | Default is generated by function (e.g. uuid(), cuid(), autoincrement(), now(), ...).                                         |
| `defaultExpression` | string                      | -       | Default is generated by database expression in supported database syntax (e.g. concat('token\_', gen_random_uuid()))::TEXT). |
| `array`             | boolean                     | `false` | Store as array (supported on string, int, float).                                                                            |
| `example`           | string \| number \| boolean | -       | Example value for OpenAPI (Swagger) schema documentation.                                                                    |

A `default` must satisfy the constraints declared on its own field (`minimum`, `maximum`, `minLength`, `maxLength`,
`pattern`, enum `values`) and match its type. The application **refuses to start** otherwise, naming every offending
field.

#### String

```ts
const config = {
  title: {
    type: 'string',
    minLength: 1,
    maxLength: 200,
    default: 'No title'
  },
  email: {
    type: 'string',
    format: 'email'
  },
  slug: {
    type: 'string',
    pattern: '^[a-z0-9-]+$'
  },
  code: {
    type: 'string',
    defaultGenerator: 'uuid()'
  }
};
```

| Property    | Type                                                                                  | Description                          |
| ----------- | ------------------------------------------------------------------------------------- | ------------------------------------ |
| `type`      | `'string'`                                                                            | String field type.                   |
| `minLength` | number                                                                                | Minimum string length.               |
| `maxLength` | number                                                                                | Maximum string length.               |
| `format`    | `'email'` \| `'hostname'` \| `'ipv4'` \| `'ipv6'` \| `'uri'` \| `'uuid'` \| `'regex'` | Built-in format validation.          |
| `pattern`   | string                                                                                | Custom regex pattern for validation. |

String defaults can also be ID generators: `'uuid()'`, `'uuid(7)'`, `'cuid()'`, `'cuid(2)'`, `'nanoid()'`, which also
size the column (see [Generated column types](#generated-column-types)).

`maxLength` sizes the `VARCHAR` column on PostgreSQL and MySQL, and the `NVARCHAR` column on SQL Server, whose `VARCHAR`
holds no Unicode. A length beyond the longest one of the database is stored in its text type instead: `MEDIUMTEXT` above
16,383 characters on MySQL, `NVARCHAR(MAX)` above 4,000 on SQL Server, and `TEXT` above 10,485,760 on PostgreSQL. SQLite
keeps the plain column.

#### Number (int, bigInt, float)

```ts
const config = {
  price: {
    type: 'float',
    minimum: 0
  },
  quantity: {
    type: 'int',
    minimum: 0,
    maximum: 10000
  }
};
```

| Property  | Type                               | Description        |
| --------- | ---------------------------------- | ------------------ |
| `type`    | `'int'` \| `'bigInt'` \| `'float'` | Number field type. |
| `minimum` | number                             | Minimum value.     |
| `maximum` | number                             | Maximum value.     |

Integer defaults can be `'autoincrement()'`.

#### Boolean

```ts
const config = {
  enabled: {
    type: 'boolean',
    default: true
  }
};
```

| Property | Type        | Description         |
| -------- | ----------- | ------------------- |
| `type`   | `'boolean'` | Boolean field type. |

#### DateTime

```ts
const config = {
  publishedAt: {
    type: 'dateTime',
    defaultGenerator: 'now()'
  },
  eventDate: {
    type: 'dateTime',
    format: 'date'
  }
};
```

| Property | Type                                  | Description          |
| -------- | ------------------------------------- | -------------------- |
| `type`   | `'dateTime'`                          | DateTime field type. |
| `format` | `'date-time'` \| `'time'` \| `'date'` | DateTime format.     |

Default can be `'now()'` for current timestamp.

#### JSON

```ts
const config = {
  metadata: {
    type: 'json',
    default: {}
  }
};
```

| Property | Type     | Description                                          |
| -------- | -------- | ---------------------------------------------------- |
| `type`   | `'json'` | JSON field type. Stores arbitrary objects or arrays. |

On SQLite the default is written to the schema as the quoted SQL literal (`@default(dbgenerated("'{}'"))`), since the
migrations of Prisma would write a plain `@default("{}")` unquoted, which SQLite rejects.

SQL Server has no JSON type, so the field is an `NVARCHAR(MAX)` column holding the serialized value, which the data
layer
serializes on every write and parses in every result, the included relations too. Its Prisma client type is `string`,
and the JSON filters of Prisma (`path`, `array_contains`, ...) are not available on it.

#### Enum

```ts
const config = {
  status: {
    type: 'enum',
    values: ['Draft', 'Active', 'Sold'],
    default: 'Draft'
  }
};
```

| Property | Type     | Description                     |
| -------- | -------- | ------------------------------- |
| `type`   | `'enum'` | Enum field type.                |
| `values` | string[] | Allowed enum values (required). |

SQL Server has no enums, so the field is an `NVARCHAR` column sized to the longest value, the values still validated by
the API. Its Prisma client type is `string`.

### Relations

```ts
// src/resources/product/model.ts
const config = {
  relations: {
    category: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'products',
      output: {
        type: 'always'
      }
    },
    reviews: {
      model: 'Review',
      type: 'oneToMany',
      mappedBy: 'product',
      output: {
        type: 'single',
        count: true
      }
    }
  }
};
```

```ts
// src/resources/category/model.ts
const config = {
  relations: {
    products: {
      model: 'Product',
      type: 'oneToMany',
      mappedBy: 'category',
      output: {
        type: 'single'
      }
    }
  }
};
```

```ts
// src/resources/review/model.ts
const config = {
  relations: {
    product: {
      model: 'Product',
      type: 'manyToOne',
      mappedBy: 'reviews',
      input: {
        type: 'none'
      }
    }
  }
};
```

| Property        | Type              | Default      | Description                                                              |
| --------------- | ----------------- | ------------ | ------------------------------------------------------------------------ |
| `model`         | string            | **required** | Target model name.                                                       |
| `type`          | RelationType      | **required** | `'oneToOne'`, `'oneToMany'`, `'manyToOne'`, or `'manyToMany'`.           |
| `owner`         | boolean           | `false`      | This side owns the foreign key column (implied by `manyToOne`).          |
| `mappedBy`      | string            | -            | Name of the inverse relation on the target model.                        |
| `required`      | boolean           | `true`       | Whether the relation is required (nullable foreign key if not required). |
| `minItems`      | number            | -            | Minimum items for list relations.                                        |
| `orphanRemoval` | boolean           | `false`      | Delete the related records an update removes from the relation.          |
| `filter`        | boolean           |              | Filter by the fields of the related records (below).                     |
| `onDelete`      | ReferentialAction | -            | Foreign key action on delete.                                            |
| `onUpdate`      | ReferentialAction | -            | Foreign key action on update.                                            |
| `index`         | boolean           | `true`       | Index the foreign key column; `false` leaves it unindexed.               |
| `input`         | RelationInput     | -            | Input DTO configuration.                                                 |
| `output`        | RelationOutput    | -            | Output DTO configuration.                                                |

**ReferentialAction values**: `'cascade'`, `'restrict'`, `'noAction'`, `'setNull'`, `'setDefault'`

Without an explicit `onDelete`, a **required** owning relation falls back to `restrict`, so deleting the referenced
record fails with a foreign key violation while any child row still exists. Set `onDelete: 'cascade'` on relations whose
rows are owned by the parent and meaningless without it. Optional owning relations (`required: false`) fall back to
`setNull`, which already lets the referenced record be deleted.

The stored files of the records a `cascade` removes are cleaned up together with the files of the deleted record. A
model with soft delete applies the same actions itself, see its section.

SQL Server rejects a referential action forming a cycle or a second path of actions between two tables, i.e. a self
relation, or two relations from the same table. `weaver generate` then writes `onDelete: NoAction, onUpdate: NoAction`
on the foreign keys whose action would form one, always on the `createdBy` and `deletedBy` relations to the auth model,
and keeps the declared actions before the implicit `setNull` ones, in the order of the models and their fields. The
actions on update are `NoAction` unless declared, since the ids never change. A `cascade` or `setNull` the database
leaves out is applied by the data layer before every `delete` and `deleteMany` of the referenced records, in their
transaction, so the deletes behave as on the other databases, except for a nested `delete` of an update
(`orphanRemoval`), which only the database actions follow.

With `orphanRemoval: true`, an update deletes the related records it removes from the relation instead of only
disconnecting them. The orphans are deleted like any other record: their stored files are removed following
`onResourceDeleted` and the records cascading from them are removed too. Orphans of a model with `softDelete` enabled
are soft deleted instead, keep their
references for a manual restore, and keep their files unless a field sets `onResourceSoftDeleted: 'delete'`.

#### Relationship types

The `type` property declares the relation cardinality explicitly, and `owner` marks the side that holds the foreign key
column in the generated table:

**One-to-One** (`type: 'oneToOne'`): Both sides reference a single record. The side with `owner: true` holds a unique
foreign key; the inverse side is always optional.

```ts
// User model
const config = {
  relations: {
    profile: {
      model: 'Profile',
      type: 'oneToOne',
      mappedBy: 'user',
      owner: true,
      required: false // otherwise the Profile DTO must be sent when creating the user resource
    }
  }
};
```

```ts
// Profile model
const config = {
  relations: {
    user: {
      model: 'User',
      type: 'oneToOne',
      mappedBy: 'profile'
    }
  }
};
```

**One-to-Many** (`type: 'oneToMany'` and `type: 'manyToOne'`): The "many" side holds the foreign key and references a
single record, declared as `manyToOne`; the "one" side holds a list of related records, declared as `oneToMany`. A
`manyToOne` relation is the same as a `oneToMany` relation with `owner: true`, which is still accepted.

```ts
// Category model (one, list side)
const config = {
  relations: {
    products: {
      model: 'Product',
      type: 'oneToMany',
      mappedBy: 'category'
    }
  }
};
```

```ts
// Product model (many, foreign key side)
const config = {
  relations: {
    category: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'products'
    }
  }
};
```

**Many-to-Many** (`type: 'manyToMany'`): Both sides hold lists of related records, joined through an implicit join
table. The `owner` property has no effect on this relation type.

```ts
// Post model
const config = {
  relations: {
    tags: {
      model: 'Tag',
      type: 'manyToMany',
      mappedBy: 'posts'
    }
  }
};
```

```ts
// Tag model
const config = {
  relations: {
    posts: {
      model: 'Post',
      type: 'manyToMany',
      mappedBy: 'tags'
    }
  }
};
```

#### Relation pair validation

`weaver generate` validates every bidirectional relation pair linked through `mappedBy` and fails schema generation with
a descriptive error when the two sides are inconsistent:

- Both sides must declare the same relation `type`, where a `manyToOne` side pairs with a `oneToMany` side.
- The mapped relation must reference the declaring model back via its `model` property.
- For `oneToOne` and `oneToMany` relations, exactly one side must declare `owner: true` (neither or both is an error).

A relation whose `mappedBy` field does not exist on the target model is treated as single-sided and skipped by the
validation; an inverse field is generated automatically in the Prisma schema.

#### Relation input

| Property      | Type                                            | Description                                                                                           |
| ------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `type`        | `'all'` \| `'create'` \| `'update'` \| `'none'` | When the relation field is available as input.                                                        |
| `allowCreate` | boolean                                         | Allow creating related records inline (input objects without an `id`).                                |
| `allowUpdate` | boolean                                         | Allow updating related records inline on parent update requests (input objects with a required `id`). |
| `uniqueKey`   | string                                          | Unique field matching existing records, turning an inline create into a connect-or-create.            |

Both flags are off by default: a relation only connects existing records unless `allowCreate` / `allowUpdate` is set.

By default, a relation input only connects existing records. It accepts an id value, an `{ id }` object, or an array of
either for list relations. The `allowCreate` and `allowUpdate` flags also accept the related model's own data:

- **`allowCreate: true`** — input objects **without** an `id` create the related record inline. The accepted fields are
  the related model's create data, without its own relations and files (`<Model>RelationCreate`).
- **`allowUpdate: true`** — input objects **with** an `id` and further fields update the related record inline
  (`<Model>RelationUpdate`). Objects carrying only an `id` are connected instead. This applies to parent **update**
  requests only. On parent **create** requests an object with an `id` connects the record and carries no other field,
  since the database updates relations only within an update action.

Each relation item is validated against the exact shapes the relation accepts for the action: a bare id, an `{ id }`
object (or `<Model>RelationUpdate` when inline updates apply), and `<Model>RelationCreate` when inline creation is
enabled. The presence of the `id` tells an inline update from an inline create. A field the matched shape does not
accept is rejected with a `400` `VALIDATION_FAILED` error naming it, i.e. a create-only field sent with an `id`
(`posts.0.slug` "is not allowed"), and so is a missing required create field (`posts.0.slug` "is required"). A
service called directly applies the same rules, throwing `RESOURCE_INVALID_RELATION` with the `unknownFields` or the
`missingFields` of the payload.

The policy of the related model applies to the records a relation input reaches, as through the model's own routes. A
connect (and the existing record a `uniqueKey` matches) needs a record its `readRestrictions` let the user read. A
record a relation write changes needs the `readRestrictions` and the `checkAccess` of an `update`: an inline update,
which also gets the `writeRestrictions` of an `update` merged into its data, and a record attached or detached by
writing its foreign key (added to or left out of a `oneToMany` list, or a single relation of the side without the key).
The `writeRestrictions` of an `update` run for an attached record too (the existing record a `uniqueKey` matches
included), with its `id` only, so one that throws refuses it, while the values it returns are not written. A record
already attached is not checked again. The policy and the tenant of a related model apply without a
`service.ts` of its own. An orphan an update deletes (`orphanRemoval`) needs those of a `delete`. Detaching a `manyToMany`
record, or the record of the side holding the key, changes no related record and is not checked. A record the policy
hides is rejected like a missing one, with a `400` `RESOURCE_INVALID_RELATION` error, so the response never tells it
exists. A record created inline (and the create of a `uniqueKey` connect-or-create, even when it matches an existing
record) gets the `writeRestrictions` of a `create` of its model merged into its data. A `checkAccess` denying the
`create`, `update` or `delete` refuses the write with a `403` `RESOURCE_FORBIDDEN` error naming the related model and
the action. A connect of a record the relation already holds is not checked again, a record the write changes or
deletes is matched in memory when the relation holds it (the database counting the ones only it can match, once per
relation and action), and a call with internal access (`withoutPolicies`) checks none.

Connect, create, and update inputs can be mixed within one list relation request:

```ts
// PATCH /api/users/1
{
  posts: [
    5, // connect post 5 by id
    { id: 7, title: 'Renamed' }, // update post 7 inline
    { title: 'Fresh post', slug: 'new' } // create a new post inline
  ];
}
```

Records without an `id` require `allowCreate: true`. Otherwise, the request fails with a `400` error and the related
record has to be created through its own endpoint first. With `allowCreate` set, a `uniqueKey` matches an existing
record by that field before creating a new one, so the inline create becomes a connect-or-create. Without
`allowCreate` the `uniqueKey` has no effect. Plain connect and inline update always match related records by `id`,
so a bare value is an id on a relation with a `uniqueKey` too (`tags: [1, { name: 'Forests', slug: 'forests' }]`), and
an update keeps the current records the new value names by id or by unique key.

#### Relation output

| Property   | Type                                                 | Description                                                                                                                            |
| ---------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `type`     | `'always'` \| `'single'` \| `'multiple'` \| `'none'` | When to include the relation in output. `always` = all reads, `single` = single record reads, `multiple` = list reads, `none` = never. |
| `include`  | Record\<string, RelationOutput>                      | Nested relation output configuration.                                                                                                  |
| `maxDepth` | number                                               | Levels of a relation pointing back at its own model. Default `1`.                                                                      |
| `count`    | boolean                                              | Include a count of related records.                                                                                                    |
| `omit`     | string[]                                             | Fields of the related model left out of this relation only. Not in a nested `include`.                                                 |

A relation is typed as the related model's `<Model>Single`, so a nested record carries its own relations again and a
self-reference recurses. The schema says what a response can hold, the config how deep one is read.

A relation pointing back at its own model is read one level deep like any other, and `maxDepth` repeats it down the
tree, counting the relation itself as the first level. An `include` naming that same relation replaces the repetition;
any other `include` is applied at every level. Each level is a database join, cheap on a to-one relation such as
`parent` and expensive on a list one such as `children`.

```ts
const config = {
  relations: {
    // A category response carries three levels of ancestors
    parent: {
      model: 'Category',
      type: 'manyToOne',
      mappedBy: 'children',
      required: false,
      output: { type: 'always', maxDepth: 3 }
    },
    // Kept out of the response, counted as childrenCount instead
    children: {
      model: 'Category',
      type: 'oneToMany',
      mappedBy: 'parent',
      output: { type: 'none', count: true }
    }
  }
};
```

`omit` hides fields of the related model in this relation only (routes, MCP tools, realtime events), while its own
routes keep them; an unknown name fails the startup. A field to hide everywhere is `hidden` instead. The omitted fields
can neither be filtered nor sorted on through the relation (the filter of the relation is its own
`<Model><Relation>RelationQueryFilter` schema, i.e. `PostAuthorRelationQueryFilter`), or their values could be guessed
one condition at a time.

For the same reason a request matches a relation or a file field with `output: { type: 'none' }` by the id of the
related record only (`{ "customer": 5 }`), never by its fields, and sorts by its count only when the count is in the
output. `filter: true` on the relation opens the filter of the related model, and `filter: false` removes the relation
from the filter, as for the API keys, 2FA methods, trusted devices and linked accounts of the auth model. The calls of a
service are not limited by it.

```ts
// The author of a public post, without the contact details
const config = {
  author: {
    model: 'User',
    type: 'manyToOne',
    mappedBy: 'posts',
    output: {
      type: 'always',
      omit: ['email', 'phone']
    }
  }
};
```

A nested `include` entry carries its own `maxDepth`, applied to the model that entry belongs to:

```ts
// A post reads its category with the breadcrumb above it
const config = {
  category: {
    model: 'Category',
    type: 'manyToOne',
    mappedBy: 'posts',
    output: {
      type: 'always',
      include: { parent: { type: 'always', maxDepth: 3 } }
    }
  }
};
```

### File fields

The files are saved by `FileService` in the `Storage` provider, see [storage.md](./storage.md#fileservice-usage).

```ts
const config = {
  files: {
    photo: {
      mimeType: 'image/*',
      namePattern: 'photos/{userId}-{name}-{hash}.{extension}',
      maxSize: '2 MB',
      image: {
        quality: 80,
        maxWidth: 1200,
        maxHeight: 1200,
        fit: 'inside'
      }
    },
    documents: {
      mimeType: 'application/pdf',
      array: true,
      maxCount: 5
    }
  }
};
```

| Property                | Type                   | Description                                                                                                                                                                                 |
| ----------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mimeType`              | string \| RegExp       | Allowed MIME types (glob patterns like `'image/*'` supported).                                                                                                                              |
| `namePattern`           | string \| function     | File naming pattern or function (available variables are listed below).                                                                                                                     |
| `array`                 | boolean                | Allow multiple files.                                                                                                                                                                       |
| `maxSize`               | number \| string       | Maximum file size (e.g. `'2 MB'`, `5242880`).                                                                                                                                               |
| `maxCount`              | number                 | Maximum number of files (for array fields). The uploads of one instance to the field of a record are saved one after the other, so concurrent ones never exceed it.                         |
| `output`                | RelationOutput         | When to include file info in output, and its count. Takes no `include` or `maxDepth`.                                                                                                       |
| `onResourceDeleted`     | `'delete'` \| `'keep'` | When the owning resource is removed from the database, also by a cascade or an orphan removal. `'delete'` (default) removes files from storage, `'keep'` retains them without serving them. |
| `onResourceSoftDeleted` | `'delete'` \| `'keep'` | When the owning resource is soft deleted (see `softDelete`). `'keep'` (default) retains files for a manual restore without serving them, `'delete'` removes them from storage.              |
| `image`                 | ImageConfig            | Image compression and resize settings. Only applies to image MIME types (excluding GIF).                                                                                                    |
| `audio`                 | AudioConfig            | Audio transcoding settings, applied with `@appweaver/ffmpeg`. Only applies to audio MIME types ([Audio transcoding](#audio-transcoding)).                                                   |
| `video`                 | VideoConfig            | Video transcoding settings, applied with `@appweaver/ffmpeg`. Only applies to video MIME types ([Video transcoding](#video-transcoding)).                                                   |
| `versions`              | false \| object        | Previous versions kept with `storage.versions.enabled`, `false` for none, `{ maxCount, maxAge }` overriding the config ([File versions](./storage.md#file-versions)).                       |

The first bytes of an upload are checked against its declared type for a content a browser could run: an HTML page or
an SVG image declared as anything else (`image/png`, `text/plain`, `application/xml`), or a Windows or ELF executable
declared as anything but an executable, is rejected with `FILE_UNSUPPORTED_TYPE`. Any other content keeps its declared
type, under its usual name (`image/jpg` as `image/jpeg`, `audio/x-wav` as `audio/wav`, `audio/mp3` as `audio/mpeg`),
whether its first bytes show that type, another harmless one or none (an MP3 without an ID3 tag, a WebM declared
`audio/webm`). A text type (`text/*`, JSON, XML, CSV) is checked for markup only, so a CSV starting with `BM` is never
taken for a BMP image. A declared `application/octet-stream` takes the type its content shows. The `mimeType` of the
field is checked against the stored type.

#### Available namePattern variables

Default pattern is: `{name}-{hash}.{extension}`.

| Variable        | Type   | Description                                 |
| --------------- | ------ | ------------------------------------------- |
| `name`          | string | Original filename without extension.        |
| `extension`     | string | Original file extension.                    |
| `resourceField` | string | Field name the file is assigned to.         |
| `resourceName`  | string | Resource model name.                        |
| `resourceId`    | string | Resource ID.                                |
| `userId`        | string | Authenticated user ID.                      |
| `userEmail`     | string | Authenticated user email.                   |
| `year`          | number | Current UTC year.                           |
| `month`         | number | Current UTC month (1-12).                   |
| `day`           | number | Current UTC day of month.                   |
| `weekDay`       | number | Current UTC day of week (0-6, Sunday is 0). |
| `yearWeek`      | number | ISO week number.                            |
| `yearDay`       | number | Day of year (1-366).                        |
| `hours`         | number | Current UTC hours.                          |
| `minutes`       | number | Current UTC minutes.                        |
| `seconds`       | number | Current UTC seconds.                        |
| `milliseconds`  | number | Current UTC milliseconds.                   |
| `timestamp`     | number | Unix timestamp in milliseconds.             |
| `date`          | string | Current date in ISO 8601 format.            |
| `uuid`          | string | Generated random UUID.                      |
| `hash`          | string | Generated random hash (32 bytes).           |

#### Image compression

Configure automatic image compression and resizing by adding the `image` property to a file field. Processing only
applies to supported image MIME types: `image/jpeg`, `image/png`, `image/webp`, `image/avif`, `image/tiff`. GIF files
are passed through unchanged.

| Property         | Type                         | Description                                                                                                                                                                   |
| ---------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quality`        | number                       | Compression quality (1-100). Applies to JPEG, PNG, WebP, AVIF, and TIFF.                                                                                                      |
| `width`          | number                       | Exact resize width in pixels.                                                                                                                                                 |
| `height`         | number                       | Exact resize height in pixels.                                                                                                                                                |
| `maxWidth`       | number                       | Maximum width. Only downscales if the image exceeds this dimension.                                                                                                           |
| `maxHeight`      | number                       | Maximum height. Only downscales if the image exceeds this dimension.                                                                                                          |
| `fit`            | ImageFit                     | How the image fits the target dimensions: `'inside'` (default), `'contain'`, `'cover'`, `'fill'`, `'outside'`.                                                                |
| `maxPixels`      | number                       | The most pixels of an upload, its width times its height. A larger one is rejected before it is decoded. Default: `IMAGE_MAX_PIXELS`.                                         |
| `processing`     | `'inline'` \| `'background'` | When the image is processed: in the upload, or by a job of the queue ([Background processing](./storage.md#background-processing)). Default: `IMAGE_PROCESSING`.              |
| `keepOriginal`   | boolean                      | Keeps the upload as a file of its own beside the processed one ([Keeping the original](./storage.md#keeping-the-original)).                                                   |
| `exposeOriginal` | boolean                      | Returns the kept upload on the file (`originalUrl`, `originalMimeType`, `originalSizeBytes`, `originalChecksum`) and serves it. Private by default, as it keeps its metadata. |

`width`/`height` take precedence over `maxWidth`/`maxHeight`. When using `maxWidth`/`maxHeight`, images smaller than the
specified dimensions are not enlarged.

```ts
// Compress and limit dimensions
const config = {
  files: {
    avatar: {
      mimeType: 'image/*',
      maxSize: '5 MB',
      image: { quality: 80, maxWidth: 800, maxHeight: 800 }
    }
  }
};
```

```ts
// Exact resize for thumbnails
const config = {
  files: {
    thumbnail: {
      mimeType: 'image/jpeg',
      image: { quality: 70, width: 200, height: 200, fit: 'inside' }
    }
  }
};
```

#### Audio transcoding

Add the `audio` property to a file field to transcode its audio uploads before they are stored, with the
`@appweaver/ffmpeg` module (`npm install @appweaver/ffmpeg`, and FFmpeg on the machine, see
[storage.md](./storage.md#audio-processing)). It applies to `audio/mpeg`, `audio/mp4` (M4A), `audio/aac`, `audio/ogg`,
`audio/opus`, `audio/webm`, `audio/wav` and `audio/flac`. The audio is written in the format it is uploaded in, so the
name and the MIME type of the file stay the same. A field without `audio` stores its audio as uploaded.

| Property         | Type                         | Description                                                                                                                                                                   |
| ---------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `bitrate`        | number \| string             | Bitrate of a lossy format (MP3, AAC, Opus, Vorbis), bits per second or a string as `'64k'`. Ignored for WAV and FLAC.                                                         |
| `channels`       | number                       | Number of channels, `1` for mono.                                                                                                                                             |
| `sampleRate`     | number                       | Sample rate in Hz, i.e. `22050`.                                                                                                                                              |
| `normalize`      | boolean                      | Normalizes the loudness to -16 LUFS (EBU R128), so quiet and loud recordings play at the same level.                                                                          |
| `maxDuration`    | number \| string             | The longest audio accepted, milliseconds or a duration string (`'10m'`). A longer upload fails with `FILE_PROCESSING_FAILED`.                                                 |
| `keepMetadata`   | boolean                      | Keeps the tags of the upload (title, artist, album), removed by default. A cover image is always removed.                                                                     |
| `processing`     | `'inline'` \| `'background'` | When the audio is transcoded: in the upload, or by a job of the queue ([Background processing](./storage.md#background-processing)). Default: `AUDIO_PROCESSING`.             |
| `keepOriginal`   | boolean                      | Keeps the upload as a file of its own beside the processed one ([Keeping the original](./storage.md#keeping-the-original)).                                                   |
| `exposeOriginal` | boolean                      | Returns the kept upload on the file (`originalUrl`, `originalMimeType`, `originalSizeBytes`, `originalChecksum`) and serves it. Private by default, as it keeps its metadata. |

`bitrate`, `channels` and `sampleRate` only lower those of an upload: a 64 kbps mono recording stays as it is under
`{ bitrate: '128k', channels: 2 }`. With an empty `audio: {}` the audio is still encoded again at its own bitrate,
without its tags and its cover image, and an M4A is written with its index first, so it plays before it is downloaded.

```ts
// Voice notes: small mono files of the same loudness, at most 10 minutes
const config = {
  files: {
    voiceNote: {
      mimeType: 'audio/(mpeg|mp4|ogg|webm|wav)',
      maxSize: '20 MB',
      audio: {
        bitrate: '64k',
        channels: 1,
        normalize: true,
        maxDuration: '10m'
      }
    }
  }
};
```

The upload is transcoded in its request, which answers once the file is stored: an audio takes a fraction of its
duration, so keep `maxSize` and `maxDuration` at what a request may wait for, or set `processing: 'background'` for the
request to answer at once and a job of the queue to transcode the file
([Background processing](./storage.md#background-processing)).

#### Video transcoding

Add the `video` property to a file field to transcode its video uploads to one format every player takes, with the
`@appweaver/ffmpeg` module (`npm install @appweaver/ffmpeg`, and FFmpeg on the machine, see
[storage.md](./storage.md#video-processing)). It applies to `video/mp4`, `video/quicktime` (MOV), `video/x-m4v`,
`video/3gpp`, `video/webm`, `video/x-matroska` (MKV), `video/x-msvideo` (AVI), `video/mpeg` and `video/mp2t`. Whatever
is uploaded, the file is stored in the `format` of the config: its name gets the extension of the format and its
`mimeType` is the one of the format, so a `clip.mov` is stored and served as `clip-1f.mp4`, `video/mp4`. A field without
`video` stores its videos as uploaded.

| Property         | Type                         | Description                                                                                                                                                                              |
| ---------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`         | `'mp4'` \| `'webm'`          | The format every video is stored in: `mp4` (H.264 and AAC, played by every browser and phone) or `webm` (VP9 and Opus, smaller and slower to encode). Default: `mp4`.                    |
| `maxWidth`       | number                       | Maximum width in pixels. Only scales down a wider video, keeping its aspect ratio.                                                                                                       |
| `maxHeight`      | number                       | Maximum height in pixels. Only scales down a taller video, keeping its aspect ratio.                                                                                                     |
| `fps`            | number                       | Maximum frame rate, i.e. `30`. Only lowers the rate of an upload.                                                                                                                        |
| `bitrate`        | number \| string             | The highest bitrate of the picture, bits per second or a string as `'2500k'` or `'4m'`. The quality is constant below it.                                                                |
| `audioBitrate`   | number \| string             | Bitrate of the sound, bits per second or a string. Default: `'128k'`.                                                                                                                    |
| `muted`          | boolean                      | Removes the sound.                                                                                                                                                                       |
| `maxDuration`    | number \| string             | The longest video accepted, milliseconds or a duration string (`'10m'`). A longer upload fails with `FILE_PROCESSING_FAILED`.                                                            |
| `keepMetadata`   | boolean                      | Keeps the tags of the upload (title, creation time, location), removed by default.                                                                                                       |
| `processing`     | `'inline'` \| `'background'` | When the video is transcoded: by a job of the queue, or in the upload ([Background processing](./storage.md#background-processing)). Default: `VIDEO_PROCESSING`, which is `background`. |
| `keepOriginal`   | boolean                      | Keeps the upload as a file of its own beside the transcoded one ([Keeping the original](./storage.md#keeping-the-original)).                                                             |
| `exposeOriginal` | boolean                      | Returns the kept upload on the file (`originalUrl`, `originalMimeType`, `originalSizeBytes`, `originalChecksum`) and serves it. Private by default, as it keeps its metadata.            |

The video is turned the way it is shown (a portrait recording of a phone), written with 8 bit 4:2:0 pixels and stereo
sound, with its index first, so it plays before it is downloaded. Only its first video and audio streams are kept,
without subtitles and chapters. With an empty `video: {}` it is still transcoded to an MP4 at its own size.

```ts
// Clips of at most 5 minutes, stored as 720p MP4, the upload kept to transcode it again later
const config = {
  files: {
    clip: {
      mimeType: 'video/*',
      maxSize: '500 MB',
      video: {
        maxWidth: 1280,
        maxHeight: 720,
        fps: 30,
        bitrate: '2500k',
        maxDuration: '5m',
        keepOriginal: true
      }
    }
  }
};
```

A video takes about as long to transcode as it plays, so it is processed in the background by default: the upload
answers at once with the file as uploaded and `processingStatus: 'pending'`, and the file is served once a job of the
queue made it `ready` ([Background processing](./storage.md#background-processing)). Without a queue, or with
`processing: 'inline'`, the upload request waits for the transcoding.

### Virtual fields

Virtual fields are computed values not stored in the database. They can appear in input DTOs (to receive data) and/or
output DTOs (to return computed values).

```ts
const config = {
  virtual: {
    displayName: {
      type: 'string',
      output: {
        type: 'always',
        value: (resource) => `${resource.firstName} ${resource.lastName}`
      }
    },
    inviteCode: {
      type: 'string',
      input: {
        type: 'create'
      }
    }
  }
};
```

| Property         | Type                                                 | Description                                                |
| ---------------- | ---------------------------------------------------- | ---------------------------------------------------------- |
| _(scalar props)_ | -                                                    | All scalar field properties (type, minLength, etc.) apply. |
| `input.type`     | `'all'` \| `'create'` \| `'update'` \| `'none'`      | When the virtual field accepts input.                      |
| `input.value`    | primitive \| function                                | Default value or transformer for input.                    |
| `output.type`    | `'always'` \| `'single'` \| `'multiple'` \| `'none'` | When the virtual field appears in output.                  |
| `output.value`   | primitive \| function                                | Computed value or transformer for output.                  |

Virtual output values are applied automatically to responses of resource CRUD routes (including nested relation and file
objects) and to responses of custom `registerRoute` routes whose 2xx response schemas reference resource output models.
To apply them manually on a raw resource object (e.g. one fetched directly through a Prisma client), use the
`projectVirtualFields` helper:

```ts
import { projectVirtualFields } from '@appweaver/data';

const projected = projectVirtualFields(post, 'Post'); // sets virtual values, recursing into relations and files
```

The nested records are projected before the record itself, so an `output.value` function reads the virtual fields of
its relations. The projection of a model is compiled once, on its first use.

### Operation config (read, create, update)

Control which fields appear in each DTO. Use `pick` for an allowlist or `omit` for a deny-list.

```ts
const config = {
  create: {
    omit: ['status'] // All fields except status
  },
  update: {
    pick: ['title', 'price'] // Only title and price
  }
};
```

| Property | Type     | Description                                    |
| -------- | -------- | ---------------------------------------------- |
| `omit`   | string[] | Fields to exclude from the DTO.                |
| `pick`   | string[] | Fields to include in the DTO (overrides omit). |

`read` shapes the output of every read (`<Model>Single` and `<Model>Multiple`), `create` the `<Model>Create` input,
and `update` both `<Model>Update` (`PATCH`) and `<Model>Replace` (`PUT`), so the two update routes always accept the
same fields. The same holds for the `input: { type: 'update' }` of a relation or a virtual field, which `PUT` accepts
too. There is no separate replace config: the routes differ only by what an omitted field means (see
[update routes](#update-routes-update-replace)).

The lists apply to the relations and the file fields as well as to the scalars: `update: { omit: ['owner'] }` keeps
the `owner` relation out of the update input, and `read: { omit: ['tasks'] }` out of every read.

A create or update request sending a field its DTO excludes is rejected with a `400` `VALIDATION_FAILED` error naming
the field (`rule: "additionalProperties"`).

#### Increment and decrement

`update.operations` lets a numeric scalar (`int`, `bigInt`, `float`) of the update input be raised or lowered
atomically by the database, so two concurrent updates never lose one another:

```ts
update: {
  omit: ['uid'],
  operations: {
    viewCount: ['increment'],              // only `{ viewCount: { increment: 1 } }`, never a value
    stock: ['set', 'increment', 'decrement'] // a value, or `{ stock: { decrement: 2 } }`
  }
}
```

A field left out accepts `set` only, its value. The amount is a positive number (an integer for `int` and `bigInt`),
at most the range of the field (`maximum - minimum`) when it declares both, else the largest value of its type
(2147483647 for `int`, `Number.MAX_SAFE_INTEGER` for `bigInt`); the `minimum` and `maximum` of the field are not
checked against the result. A field without `set` is left out of
the `<Model>Replace` input (`PUT`). A service call takes the same form,
`injectService('Post').update(id, { viewCount: { increment: 1 } })`, and the hooks receive it as sent.

### Views

A model declares named views, each a narrower projection for one audience: the fields it reads (within the `read` of
the model, `audit: false` leaving the audit fields out) and the fields it writes (within its `create` and `update`),
with their write operations. A view only removes fields, never adds them. The model itself is the full shape. The
`write.operations` of a view name fields it writes, among the operations the `update.operations` of the model allow
them (a field the model leaves out accepts any), so a view cannot `set` a field the model only increments.

```ts
export default createModel({
  name: 'Post',
  scalars: {
    /* defined once */
  },
  views: {
    public: {
      read: { omit: ['seo', 'status'], audit: false },
      write: { pick: ['viewCount'], operations: { viewCount: ['increment'] } }
    }
  }
});
```

A view has the schemas of the model under its own names (`PostPublic`, `PostPublicSingle`, `PostPublicCreate`,
`PostPublicQueryFilter`, ...), and `weaver generate` writes its types (`PostPublic`, `PostPublicUpdate`,
`PostPublicQuery`, `PostPublicSort`). The application fails to start when one of these names is taken by a model
(`PostPublic`), another view or a schema of the model (a view named `single` and `PostSingle`). What binds to it:

- **Routes**: `createRoutes({ modelName: 'Post', view: 'public', ... })` registers routes of their own (at
  `public/posts` unless `path` is set) answering the shape of the view, taking only the fields it writes, and
  filtering and sorting only by the fields it reads. They are a resource of their own in the OpenAPI document and the
  generated client. Their resource events stay on the routes of the model (`events` is refused on a view).
- **Policy**: `createPolicy({ modelName: 'Post', view: 'public', readRestrictions, checkAccess, writeRestrictions })`
  applies on the calls through the view beside the policy of the model: both read restrictions apply, both access
  checks must allow, the write restrictions of both apply, those of the model winning on a field both set. In code,
  `runInView('Post', 'public', () => service.query(...))` of `@appweaver/data` calls the service of the model through
  a view, and `currentView('Post')` tells the view of the current call of the model: a call of another model it makes,
  i.e. in a hook, runs outside of the view.
- **Relations**: `output: { type: 'always', view: 'public' }` reads the related record through a view of its model,
  i.e. the public view of the author of a post, instead of listing the fields to `omit`; the filter and the sort of
  the relation are the ones of the view (`author.email` is refused when the view leaves `email` out), and the
  `readRestrictions` of the policy of the view restrict the related records beside those of the model. A call through a
  view (its routes, its MCP tools, `runInView`) sorts by the fields the view reads only, while the default sort of
  the service (`-createdAt`) still applies.
- **MCP**: the `mcp` of the routes of a view exposes tools of their own (`post_public_find`), reading its shape,
  filtering, sorting and aggregating by the fields it reads, and calling through it.
- **Aggregates**: a call through a view aggregates the fields it reads and ranges over its date fields only
  (`dateField`, the default `createdAt` included once `from`, `to` or `interval` is given).
- **Export**: the `export` route of a view reads every batch through it and writes the columns of its shape, and an
  export of any model writes a relation in the shape its `output.view` or `omit` gives it, like the responses.

### Export config

Configure CSV export behavior per field:

```ts
const config = {
  export: {
    price: {
      headerName: 'Product Price',
      mapValue: 'price'
    },
    internalNotes: {
      exclude: true
    },
    status: {
      mapValue: (val) => val.toUpperCase()
    },
    author: {
      firstName: {
        headerName: 'Given Name'
      },
      lastName: {
        headerName: 'Family Name'
      }
    }
  }
};
```

| Property     | Type               | Description                        |
| ------------ | ------------------ | ---------------------------------- |
| `headerName` | string             | Custom CSV column header name.     |
| `exclude`    | boolean            | Exclude this field from exports.   |
| `mapValue`   | string \| function | Transform the value during export. |

A `string` `mapValue` names the field to read the column value from. On a relation or file field it is read off the
related record (and off every item for array relations, joined with `,`); on a scalar field it is read off the exported
record itself. A function `mapValue` receives the field value (or each item of an array field) and returns the column
value.

Hidden fields and virtual fields with `output: { type: 'none' }` are never exported, nested in a relation either. A
relation without a `mapValue` writes one column per field of the related record, empty when the relation is null, so
every row of the file has the columns of the header. A date is written in ISO 8601, a JSON value as its JSON, and a
boolean as `1` or `0` (an empty cell is null). An array of plain values is joined with `export.csvJoinDelimiter`. A text cell a spreadsheet would run as a formula (starting with `=`, `+`, `-`, `@`, a
tab or a carriage return) is prefixed with `'`, numeric text such as a phone number excepted
(`export.csvEscapeFormulas`, on by default).

### Index config

Define database indexes as a flat array (single-field indexes) or nested arrays (composite indexes):

```ts
index: ['title']; // Single-field index on title
index: [['status', 'categoryId']]; // Composite index on status + categoryId
index: ['email', ['status', 'createdAt']]; // Both single and composite
```

Prefix a field name with `-` for a descending index or `+` for an ascending one. Without a prefix the database default
order is used:

```ts
index: ['-createdAt']; // @@index(createdAt(sort: Desc))
index: ['+title']; // @@index(title(sort: Asc))
index: [['status', '-createdAt']]; // @@index([status, createdAt(sort: Desc)])
```

The prefix is part of the index identity, so `['createdAt', '-createdAt']` emits two separate indexes.

An entry can also be a definition with options:

```ts
index: [
  { fields: ['title'], type: 'gin', ops: 'gin_trgm_ops' }, // @@index([title(ops: raw("gin_trgm_ops"))], type: Gin)
  { fields: ['-publishedAt'], where: `"status" = 'Published'` }, // a partial index
  { expression: 'lower("email")', name: 'User_email_lower_idx' } // an expression index
];
unique: [{ fields: ['slug'], where: '"deletedAt" IS NULL' }]; // unique among the live records
```

| Option       | Description                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------- |
| `fields`     | The indexed fields, with their `-`/`+` order prefix                                                           |
| `type`       | `btree`, `hash`, `gin`, `gist`, `brin` or `spgist`, PostgreSQL only                                           |
| `ops`        | The operator class of every field, PostgreSQL only (`gin_trgm_ops` with the `pg_trgm` extension)              |
| `where`      | The SQL condition of a partial index (PostgreSQL, SQLite, SQL Server), the `partialIndexes` preview of Prisma |
| `expression` | A SQL expression indexed instead of the fields (PostgreSQL, SQLite), with `type`, `ops`, `where` and `name`   |
| `name`       | The name of the index in the database                                                                         |

Prisma has no expression index, so `weaver generate` writes them into the repeatable SQL migration
`database/sql/indexes/generated.sql`, which `weaver migrate` applies ([database.md](./database.md#sql-migrations)).
An index without a `name` is named after its definition (`<table>_<hash>_idx`), so a changed `type`, `ops`, `where` or
expression creates a new index; the next file drops the one no longer generated, removed or renamed, and an index
changed under its `name` is dropped before it is created again. Commit and apply every generated version: the drop is
in the file of the next `weaver generate` only.

### Generated columns

`generatedColumns` declares columns PostgreSQL computes from the others (`GENERATED ALWAYS AS (...) STORED`), i.e. the
`tsvector` of a full-text search. They never reach the API, its filters or its types: raw SQL and the indexes read them.

```ts
createModel({
  name: 'Product',
  scalars: {
    name: { type: 'string' },
    description: { type: 'string', required: false }
  },
  generatedColumns: {
    search: {
      dbType: 'tsvector',
      expression: `to_tsvector('simple', "name" || ' ' || coalesce("description", ''))`
    }
  },
  index: [{ expression: '"search"', type: 'gin', name: 'Product_search_idx' }]
});
```

Prisma cannot create a generated column, so `weaver generate` writes it into `database/sql/columns/generated.sql`,
applied by `weaver migrate`. Once the database has it, the next `weaver generate` reads its expression back as the
database renders it (`prisma db pull`) and declares it in the Prisma schema, so Prisma never drops it, with the index of
the column by its name. The workflow of a new column, and of a changed one, is `weaver generate`, `weaver migrate`,
then `weaver generate` again; `weaver migration check` then reports no migration. A changed `dbType` or expression
drops the column and adds it again (its indexes applied again with it).

`prisma migrate dev` compares the database with what the Prisma migrations build, where a column of a SQL migration
is a drift. So `weaver migration new` first records the declared generated columns and their indexes in a Prisma
migration of their own, `<timestamp>_generated_columns`, and applies it: the statements of the SQL migration
(`ADD COLUMN IF NOT EXISTS`), changing nothing in a migrated database. It is written again only once a column or an
index of one changes; commit it with the migration created after it, and never edit it. A migration that cannot be
applied, on a database without the tables of the models, is removed and marked as rolled back. The command fails when the
schema declares a column otherwise than the database has it, i.e. before the `weaver migrate` and `weaver generate` of
a changed expression. A column removed from a model is dropped by the next Prisma migration. Query a generated column
with raw SQL:

```ts
const products = await injectService('Product').client.$queryRaw`
  SELECT id, name FROM "Product" WHERE search @@ plainto_tsquery('simple', ${text}) LIMIT 20`;
```

Every foreign key column (relation `<name>Id` columns, `createdById` and `deletedById`) is indexed automatically, since
PostgreSQL and SQLite do not index them on their own. A foreign key is skipped when it is already unique (`oneToOne`
relations and file fields) or when an explicit `index` or `unique` entry leads with it, so
`index: [['categoryId', '-publishedAt']]` replaces the automatic `@@index([categoryId])`. Set `index: false` on a
relation to leave its foreign key unindexed, i.e. for a rarely queried relation of a write-heavy model:

```ts
const config = {
  relations: {
    author: {
      model: 'User',
      type: 'manyToOne',
      index: false
    }
  }
};
```

The audit columns `createdById` and `deletedById` are always indexed.

### Unique config

`unique` takes the same shape as `index` and emits `@@unique` constraints. Use it for a combination of columns that must
be unique together; a single column is better marked with the scalar's own `unique: true`:

```ts
unique: [['provider', 'providerAccountId']]; // @@unique([provider, providerAccountId])
```

A create or update breaking the constraint fails in the database, so handle the conflict where concurrent writes can
race to insert the same combination.

A unique constraint of SQL Server holds a single NULL, so on SQL Server an optional unique column, i.e. a scalar with
`unique: true` and `required: false`, the foreign key of an optional `oneToOne` relation or of a single file field, is
generated as a unique index of its values instead, `@@unique([coverId], where: { coverId: { not: null } })`, with the
`partialIndexes` preview feature of Prisma enabled in the generator block.

### Generated models

`createModel` produces the following TypeBox schema models used internally by routes and services:

| Model                    | Purpose                                        |
| ------------------------ | ---------------------------------------------- |
| `readModel`              | Full model with all visible fields             |
| `createModel`            | Request body for create operations             |
| `updateModel`            | Request body for update operations             |
| `relationsModel`         | Relations-only subset                          |
| `virtualModel`           | Virtual fields-only subset                     |
| `filesModel`             | File fields-only subset                        |
| `readOneModel`           | Response for single-item reads                 |
| `readManyModel`          | Response for list reads                        |
| `readOneNullableModel`   | `readOneModel` or null, for optional relations |
| `createOneModel`         | Request for create endpoint                    |
| `updateOneModel`         | Request for update endpoint                    |
| `fileUploadModel`        | Request for file upload endpoint               |
| `fileDeleteModel`        | Request for file delete endpoint               |
| `fileVersionDeleteModel` | Request for file version delete endpoint       |
| `seriesModel`            | The values of the series fields                |

---

## createService

Creates a resource service with lifecycle hooks and business logic. The service handles all database operations for a
model and triggers hooks on each CRUD operation before/after.

```ts
import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Product',
  afterCreate: (resource) => {
    logger.info(`Product created: ${resource.id}`);
  },
  textSearch: {
    title: { contains: '{input}', mode: 'insensitive' }
  }
});
```

### Configuration

```ts
function createService(
  config: ResourceServiceConfig,
  options?: { override?: boolean } // override: replace the one defined for the model (default: false)
) {}
```

| Property          | Type                           | Description                                                                                                                                                   |
| ----------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modelName`       | string                         | Model name to bind this service to (required).                                                                                                                |
| `beforeFind`      | `(id) => void`                 | Hook called before finding a single resource.                                                                                                                 |
| `beforeQuery`     | `(options) => void`            | Hook called before querying resources, with the query options as given. Mutate `options` to change the query.                                                 |
| `beforeAggregate` | `(options) => void`            | Hook called before aggregation, with the aggregation options as given. Mutate `options` to change the aggregation.                                            |
| `beforeCreate`    | `(data) => void`               | Hook called before creating a resource, once its policy allows it. Mutate `data` to modify input.                                                             |
| `beforeUpdate`    | `(id, data) => void`           | Hook called before updating or replacing a resource, once its policy allows it.                                                                               |
| `beforeDelete`    | `(id) => void`                 | Hook called before deleting a resource, once its policy allows it.                                                                                            |
| `afterFind`       | `(resource) => void`           | Hook called after finding a resource.                                                                                                                         |
| `afterQuery`      | `(response) => void`           | Hook called after querying resources.                                                                                                                         |
| `afterAggregate`  | `(response) => void`           | Hook called after aggregation.                                                                                                                                |
| `afterCreate`     | `(resource, data) => void`     | Hook called after creating a resource, with the data it was created from.                                                                                     |
| `afterUpdate`     | `(resource, previous) => void` | Hook called after updating or replacing a resource, with the state the resource had before the update.                                                        |
| `afterDelete`     | `(resource) => void`           | Hook called after deleting a resource.                                                                                                                        |
| `textSearch`      | object \| function             | The full-text index of fields (`{ mode: 'fts', fields }`), a Prisma filter object (`'{input}'` as the placeholder) or a function `(input: string) => filter`. |

The hooks before a write run after the policy of the model: `beforeCreate` once the `writeRestrictions` are merged into
the data and `checkAccess` allows it, `beforeUpdate` and `beforeDelete` once the record is found under the
`readRestrictions` and passes `checkAccess`. A refused request never reaches a hook, and a hook sees the values the
policy sets (i.e. the `author` of a create). The restrictions win over what the hook writes, and `checkAccess` runs
again on the data a `beforeCreate` leaves. A field only a hook sets is therefore missing from the first `checkAccess`
of a `create`: set the owner of a record in `writeRestrictions`.

All hooks can be synchronous or return a `Promise`. Every operation also emits a resource event once committed,
received with `onResourceEvent` ([events.md](./events.md)), and the service calls made inside `runTransaction` commit
together ([database.md](./database.md#transactions)).

### Service methods

The created service exposes the following methods:

| Method      | Signature                                      | Description                                                                                                                                |
| ----------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `find`      | `(id) => Promise<ReadOne>`                     | Find a single resource by ID.                                                                                                              |
| `single`    | `(filter?, sort?) => Promise<ReadOne \| null>` | Find the first resource matching the filter, ordered by `sort` (default `-createdAt`), or `null` when none matches.                        |
| `query`     | `(options?) => Promise<QueryResponse>`         | Query resources with filtering, pagination, and sorting (see [Query sorting](#query-sorting) and [Cursor pagination](#cursor-pagination)). |
| `count`     | `(filter?) => Promise<number>`                 | Count the resources matching the filter.                                                                                                   |
| `exists`    | `(filter?) => Promise<boolean>`                | Check whether any resource matches the filter.                                                                                             |
| `aggregate` | `(options) => Promise<AggregateResponse>`      | Aggregate resources with time-series grouping (see [Aggregate selection](#aggregate-selection)).                                           |
| `create`    | `(data) => Promise<ReadOne>`                   | Create a new resource.                                                                                                                     |
| `update`    | `(id, data) => Promise<ReadOne>`               | Update the given fields of a resource (`PATCH /:id`).                                                                                      |
| `replace`   | `(id, data) => Promise<ReadOne>`               | Replace a resource as a whole (`PUT /:id`).                                                                                                |
| `delete`    | `(id) => Promise<ReadOne>`                     | Delete a resource.                                                                                                                         |
| `client`    | `ResourceClient` (property)                    | Database client of the model, for operations outside the model contract.                                                                   |

`query` takes the options `filter`, `page` (default `1`), `size` (default `50`), `sort` (default `-createdAt`),
`cursor`, and `totalCount` (default `false`), and `aggregate` the options `select` (required), `filter`, `dateField`
(default `createdAt`), `from`, `to`, and `interval` (see [Aggregate selection](#aggregate-selection)). Both are the same shape as the bodies
of the `POST /query` and `POST /aggregate` routes, and as the query parameters of their GET variants:

```ts
const posts = injectService('Post');
const page = await posts.query({
  filter: { status: 'Published' },
  size: 20,
  sort: '-publishedAt'
});
const latest = await posts.single({ status: 'Published' }, '-publishedAt');
const drafts = await posts.count({ status: 'Draft' });
```

### Typed models

The types `weaver generate` emits register every model in the `ResourceRegistry` of `@appweaver/common`, so the
factories and `injectService` infer the model types from a model name:

- `createService({ modelName: 'Post' })` and `createAuthService` type their hooks with `Post`, `PostCreate`, and
  `PostUpdate`, and the `replace` method of the service with `PostReplace`.
- `createPolicy({ modelName: 'Post' })` types the records its callbacks receive as `Post` along with the foreign key
  columns of the database record.
- `injectService('Post')` returns the `PostResourceService` alias.
- The `modelName` of every factory, and the `model` of a relation, only accept registered model names, and the
  `mappedBy` of a relation suggests the relations of the target model.

```ts
import { injectService } from '@appweaver/core';

const posts = injectService('Post'); // PostResourceService
```

Never pass the model types as generic arguments. A model added since the last `weaver generate` is not registered
yet, so run `weaver generate` after adding or renaming a model or a relation. The `--no-registry` flag of
`weaver generate` skips the registration.

The `PostResourceService` alias is `IResourceService<Post, PostMultiple, PostCreate, PostUpdate, PostQuery>`, so the
`<Model>Query`, `<Model>Sort`, and `<Model>Aggregate` aliases are exactly the inputs its methods accept.

The `create` and `update` inputs are the model's declared contracts, so a field an operation config omits, a hidden
scalar, or a relation with `input: { type: 'none' }` is deliberately not part of them. A write outside the contract
belongs on `service.client`, the database client of the model.

### Query filters

The `filter` option of `query` and `aggregate`, and the `filter` argument of `single`, `count`, `exists`, and `export`
mirror the WHERE part of a database query. The matching
`POST /query`, `POST /aggregate`, and `POST /export` routes accept the same structure, validated against a generated
per-model `<Model>QueryFilter` schema that rejects unknown and hidden fields with a `400` `VALIDATION_FAILED` error
naming the field, i.e. `{ "field": "filter.titel", "rule": "additionalProperties", "message": "is not allowed" }`.

A filter is bounded, so one request cannot build a query the database takes seconds to plan: at most
`resource.filterMaxConditions` conditions (every field and operator key, nested filters included, `1000`),
`resource.filterMaxDepth` nesting levels (`10`) and `resource.filterMaxListValues` values in a list (`2000`). A filter
beyond them is refused with `400` `RESOURCE_FILTER_TOO_COMPLEX`, the details naming the `limit` and its `max`, before the
request is validated; the service methods check the same limits. A JSON body is limited to `server.jsonBodyMaxSize`
(`10M`), apart from the uploads (`server.bodyMaxSize`).

**Logical operators** (filter level) — take a single filter object (each entry becomes one condition) or a list of them:

| Operator | Description                               |
| -------- | ----------------------------------------- |
| `_and`   | All nested conditions must match.         |
| `_or`    | At least one nested condition must match. |
| `_not`   | No nested condition may match.            |
| `_nor`   | Alias of `_not`.                          |

**Comparison operators** (field level) — combined inside one object, all must match:

| Operator                        | Description                                                                                                                                                                                                                                     |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `_eq`                           | Equal to the given value.                                                                                                                                                                                                                       |
| `_ne`                           | Not equal to the given value.                                                                                                                                                                                                                   |
| `_gt`, `_gte`, `_lt`, `_lte`    | Greater/lower than (or equal to) the given value.                                                                                                                                                                                               |
| `_in`, `_nin`                   | Included / not included in the given list.                                                                                                                                                                                                      |
| `_between`                      | Inside the inclusive `[min, max]` range.                                                                                                                                                                                                        |
| `_like`                         | SQL LIKE pattern with `%` wildcards (`Luk%` → starts with, `%avatar%` → contains, `%png` → ends with, no wildcard → equals).                                                                                                                    |
| `_ilike`                        | Case-insensitive `_like`: `mode: 'insensitive'` on PostgreSQL, the collation on MySQL and SQL Server (insensitive by default). On SQLite a pattern with a wildcard ignores the ASCII case (`LIKE`, like `_like`), one without compares exactly. |
| `_starts`, `_ends`, `_contains` | Starts with / ends with / contains the given string.                                                                                                                                                                                            |
| `_exists`                       | Not null (`true`) or null (`false`).                                                                                                                                                                                                            |
| `_not`                          | Negates a nested operator object or plain value.                                                                                                                                                                                                |

**List (array scalar) operators**: `_has`, `_hasSome`, `_hasEvery`, `_isEmpty`.

**Relation operators**: `_some`, `_every`, `_none` take a filter of the related model; `_exists` maps to an `is`/`isNot`
null check on a single relation and to `some`/`none` on a list relation.

**Plain value shorthands**: a bare value matches by equality, a list by inclusion, a two-value list on a numeric or date
field as an inclusive range, a value or list on a relation by id, an array field uses `has`/`hasSome`, and `null`
matches missing values or related records.

```json
{
  "filter": {
    "_and": {
      "firstName": {
        "_eq": "Luka",
        "_exists": true
      },
      "avatar": {
        "_or": {
          "title": {
            "_eq": "New user avatar"
          },
          "description": {
            "_like": "%avatar%"
          }
        },
        "originalName": {
          "_eq": "new_user_avatar.png"
        }
      }
    },
    "_or": [
      {
        "firstName": {
          "_like": "Luk%"
        }
      },
      {
        "lastName": "Matošević"
      }
    ],
    "tags": {
      "_some": {
        "name": {
          "_contains": "news"
        }
      }
    }
  },
  "page": 1,
  "size": 50,
  "sort": "-createdAt",
  "totalCount": true
}
```

The `QueryFilter<T>` type from `@appweaver/common` provides code completion, and `weaver generate` emits a
`<Model>Query = QueryFilter<Model>` alias per model:

```ts
import { QueryFilter } from '@appweaver/common';
import { User, UserQuery } from '@/types/generated';

const filter: UserQuery = {
  _and: {
    firstName: { _eq: 'Luka' },
    loginAt: { _exists: true }
  }
};
const users = await userService.query({ filter });
```

### Query sorting

The `sort` argument of `query` and `export` (and the `sort` property of the `POST /query` and `POST /export` request
bodies) accepts two interchangeable forms, both applying their fields in the declared order:

```json
{
  "sort": "-author.createdAt,tagsCount,id"
}
```

```json
{
  "sort": {
    "author": {
      "createdAt": "desc"
    },
    "tagsCount": "asc",
    "id": "asc"
  }
}
```

In the string form a `-` prefix sorts descending (`+` or no prefix ascending) and a dot notation path targets a relation
field. In the object form a relation takes a nested object, and the only accepted directions are the lower case `asc`
and `desc`.

| Field                  | String form         | Object form                         | Notes                                                                                  |
| ---------------------- | ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------- |
| Scalar, `id`, audit    | `title`, `-id`      | `{ title: 'asc' }`                  | Hidden scalars, array scalars, and virtual fields cannot be sorted by.                 |
| To-one relation field  | `-author.createdAt` | `{ author: { createdAt: 'desc' } }` | The relation must be included in the response of the action, at any nesting depth.     |
| To-many relation count | `-tagsCount`        | `{ tagsCount: 'desc' }`             | Sorts by the number of related records; the relation name alone (`-tags`) is an alias. |

Anything else — a relation the action does not include, a field of a to-many relation, a hidden or virtual field, an
unknown sort direction — is rejected with a `400` error naming the offending field instead of reaching the database.
Over HTTP the sort object is additionally validated against a generated per-model `<Model>QuerySort` schema, which
rejects unknown fields the same way the query filter schema does.

The default sort is `-createdAt`. Every sort is terminated with the primary key when it does not already order by one,
so paging stays deterministic, and the `createdAt` entry is dropped for models configured with
`audit: { createdAt: false }`.

Sort inputs are typed by `QuerySort<T>` from `@appweaver/common`, and `weaver generate` emits a
`<Model>Sort = QuerySort<<Model>Multiple>` alias per model, built from the query output model so it only offers the
relations a query response includes:

```ts
import { PostSort } from '@/types/generated';

const sort: PostSort = { author: { lastName: 'asc' }, createdAt: 'desc' };
const posts = await postService.query({ sort });
```

### Query response

```ts
const config = {
  resultCount: 50, // Items in this page
  totalCount: 123, // Items matching the filter, up to resource.countLimit; null unless totalCount was asked
  totalCountExact: true, // false when the count stopped at resource.countLimit or a full-text search at resource.textSearchMaxMatches; null when not counted
  nextCursor: '...', // Cursor of the following page, absent on the last page
  prevCursor: '...', // Cursor of the preceding page, absent on the first page
  items: [] // Page data
};
```

### Cursor pagination

The response returns a `nextCursor` and a `prevCursor`; send one back as `cursor` to get that page. The direction is
part of the cursor, so a request never names one. A cursor takes precedence over `page` and does not slow down on the
later pages.

```ts
// First page counted, the following ones skipping the count
let result = await postService.query({ size: 50, totalCount: true });

while (result.nextCursor) {
  result = await postService.query({ size: 50, cursor: result.nextCursor });
}
```

```json5
// POST /posts/query
{
  filter: {
    enabled: true
  },
  size: 50,
  sort: '-createdAt',
  cursor: 'eyJpIjo0MiwiZiI6IkhkQjVfa2VMTVlyNyJ9'
}
```

`totalCount` defaults to `false` (returned as `null`): ask for it on the first page only, since it scans the matching
records. The count stops at `resource.countLimit` (10,000), answering that number with `totalCountExact: false`. An
offset page skipping more than `resource.maxOffset` records (10,000) is refused with `400 RESOURCE_OFFSET_TOO_LARGE`:
page deeper with the cursors, which never slow down.

A cursor is opaque and bound to the query that issued it: reusing one under a different resource, filter, or sort is
rejected with a 400.

### Aggregate selection

The `select` argument of `aggregate` (and the required `select` property of the `POST /aggregate` request body) holds
the operators to apply per field. Only the fields the database can aggregate are accepted, which are the numeric and
date scalars of the model together with its numeric `id` and audit fields:

| Field kind                         | Operators                                            |
| ---------------------------------- | ---------------------------------------------------- |
| Numeric (`int`, `bigInt`, `float`) | `count`, `sum`, `avg`, `min`, `max`, `first`, `last` |
| Date (`dateTime`)                  | `count`, `min`, `max`, `first`, `last`               |

```json
{
  "select": {
    "counter": {
      "count": true,
      "sum": true,
      "avg": true,
      "first": true,
      "last": true
    },
    "publishedAt": {
      "min": true,
      "max": true
    }
  },
  "dateField": "createdAt",
  "from": "2026-01-01T00:00:00.000Z",
  "to": "2026-01-08T00:00:00.000Z",
  "interval": "1d"
}
```

**The range and the periods**: `from` is inclusive and `to` exclusive, on the `dateField`. Without them the aggregate
covers every record of the filter. `interval` splits the range into periods, an amount and a unit of `s`, `m`, `h`,
`d`, `w`, `mo` or `y` (`'15m'`, `'1d'`, `'3mo'`), the calendar units (`d` and longer) in the local time of the server,
keeping the time of day across daylight saving time changes. Without `from` the periods start at the earliest record
of the filter truncated to the unit, without `to` they end after the latest one, and a filter matching no record
answers no period. Without `interval` the response holds the `total` only (`items: []`). A range of more than
`resource.aggregateMaxPeriods` periods (1000, at most 10,000) is rejected with `RESOURCE_INVALID_AGGREGATE`.

**One statement**: the aggregate runs as one SQL statement, the records grouped by period, the total in a row of its
own, and `first` and `last` taken with window functions. A filter it cannot express in SQL (a relation, a JSON or a list
filter) falls back to one Prisma aggregation per period in a transaction, with up to two extra queries per non-empty
period for `first` and `last`.

**`first` and `last`** take the value held by the earliest and the latest record of a period, ordered by the aggregated
`dateField` (ties broken by `id`), or `null` for a period holding no record.

Any other field, an operator its field kind does not support, and an empty selection are rejected with a `400` error.
Over HTTP the selection is also validated against a generated per-model `<Model>AggregateSelect` schema. The `dateField`
must be a date field of the model (`createdAt` by default).

Selections are typed by `AggregateSelect<T>` from `@appweaver/common`, with a `<Model>Aggregate` alias emitted per
model:

```ts
import { PostAggregate } from '@/types/generated';

const select: PostAggregate = {
  counter: { sum: true },
  createdAt: { max: true }
};
const stats = await postService.aggregate({ select });
```

`aggregate` infers the response type from the selection it is given, so a selection passed as an object literal, or
declared with `satisfies`, narrows the response to the fields it names, while one annotated as `<Model>Aggregate` keeps
every aggregatable field of the model:

```ts
const narrow = await postService.aggregate({
  select: { counter: { sum: true } }
});
narrow.total.counter?.sum; // typed
narrow.total.createdAt; // compile error, the field was not selected

const select = { counter: { sum: true } } satisfies PostAggregate; // narrows and checks against the model
const wide: PostAggregate = { counter: { sum: true } }; // keeps the whole model in the response type
```

### Aggregate response

The response shape follows whatever was selected, and its type carries the fields of the selection (see
[Aggregate selection](#aggregate-selection)). Each aggregated field holds one property per operator applied to it, and
the operators the selection left out are `undefined`:

```ts
const resp = {
  total: AggregateValue, // Overall aggregation
  items: Array<AggregateResult> // Per-period results
};

// Each AggregateResult:
const result = {
  date: 'Date', // the start of the period
  result: {
    [field]: {
      count: 123,
      min: 123, // an ISO date string for a date field
      max: 123, // an ISO date string for a date field
      avg: 123, // numeric fields only
      sum: 123, // numeric fields only
      first: 123, // value of the earliest record of the period
      last: 123 // value of the latest record of the period
    }
  }
};
```

### Text search example

The full-text mode matches the `searchText` of a query with the full-text index of the database, set up when the
application starts and by `weaver migrate` (with the user of `database.migrationUrl`), like the PostGIS triggers. Use it
beyond a few thousand records, where the `contains` of the object form reads every row (184 ms a query at 100k posts on SQLite, 7 ms with the index):

```ts
export default createService({
  modelName: 'Post',
  textSearch: {
    mode: 'fts',
    fields: ['title', 'excerpt', 'content'],
    language: 'english' // PostgreSQL text search configuration, SQL Server column language (default: simple)
  }
});
```

- Every word of the text (a run of letters and digits, at most 16, the rest of the text ignored) must match the start
  of a word of one of the fields, the case ignored: `trail vele` matches "Walking the Velebit trail". The diacritics
  are ignored on SQLite, kept on PostgreSQL (unless the `language` is a configuration with `unaccent`), and compared
  by the collation on MySQL and the accent sensitivity of the catalog on SQL Server.
- The query keeps the `resource.textSearchMaxMatches` (1,000) most relevant matches, then applies the rest of the
  filter, the policy and the sort, so a broad search may miss records the filter and the policy would keep. Its count
  stops there too, answered with `totalCountExact: false` when the search reached the limit.
- The index, per database: an FTS5 table kept in line by triggers on SQLite (`<table>_fts_<hash>`, keyed by the
  integer id, or by a table of the keys `<table>_fts_<hash>_keys` for a string id, whose `rowid` a table copy
  renumbers), set up again when a Prisma migration redefining the table dropped its triggers, and left out of the
  migrations by `weaver migration new` and `weaver migration check`, a GIN index of the
  `to_tsvector` of the fields on PostgreSQL, a `FULLTEXT` index on MySQL (the words shorter than `innodb_ft_min_token_size`,
  3 by default, and its stop words are not indexed, and Prisma sees it as a drift, see
  [database.md](./database.md)), and a full-text index of the primary key on SQL Server, which
  needs the Full-Text Search feature installed and fills the index in the background, a new record matching a moment
  later. A change of the fields replaces the index when the application starts; on SQL Server a change of the
  `language` alone is not detected, drop the index (`DROP FULLTEXT INDEX ON [Post]`) to have it created again.
- The fields are string scalars of the model, not lists.

Object form with placeholder, replaced by the searched text wherever it appears in a string value:

```ts
const config = {
  textSearch: {
    title: {
      contains: '{input}',
      mode: 'insensitive'
    }
  }
};
```

An `OR` given as an object is turned into a list, each entry becoming one condition, as the `_or` filter operator does:

```ts
const config = {
  textSearch: {
    OR: {
      title: { contains: '{input}' },
      excerpt: { contains: '{input}' }
    }
  }
};
```

`mode: 'insensitive'` is supported on PostgreSQL and MongoDB only, the database rejects it on SQLite, MySQL, and SQL
Server, where `contains` already ignores the case with the default collation (ASCII letters only on SQLite).

Function form for complex queries:

```ts
const config = {
  textSearch: (input) => ({
    OR: [
      { title: { contains: input, mode: 'insensitive' } },
      { description: { contains: input, mode: 'insensitive' } }
    ]
  })
};
```

---

## createRoutes

Creates CRUD route definitions for a resource. Routes are automatically registered with Fastify and derive their
request/response schemas from the resource model.

```ts
import { createRoutes } from '@appweaver/web';

export default createRoutes({
  modelName: 'Product',
  path: '/products',
  find: { roles: ['Admin', 'User'], rateLimit: { max: 100 } },
  actions: ['find', 'query', 'create', 'update', 'replace'], // no delete
  query: { cache: { ttl: 5000 } },
  create: { permissions: ['product:create'] }
});
```

### Configuration

```ts
function createRoutes(
  config: ResourceRoutesConfig,
  options?: { override?: boolean } // override: replace the one defined for the model (default: false)
) {}
```

| Property            | Type                         | Description                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `modelName`         | string                       | Model name to bind routes to (required).                                                                                                                                                                                                                                                                                                                                                                                                               |
| `path`              | string                       | Custom base URL path (default: derived from model name).                                                                                                                                                                                                                                                                                                                                                                                               |
| `actions`           | (ResourceAction \| 'crud')[] | The actions whose routes are registered, `crud` standing for `find`, `query`, `create`, `update`, `replace` and `delete` (default: `['crud']`). `aggregate`, `export`, the bulk, file and series actions are registered only when listed: `files` stands for `fileUpload`, `fileDelete`, `fileVersions` and `fileVersionDelete`, `series` for `seriesWrite`, `seriesQuery` and `seriesDelete` (see [File and series routes](#file-and-series-routes)). |
| `defaults`          | QueryRouteConfig             | Config applied to every route (see [Route defaults](#route-defaults)).                                                                                                                                                                                                                                                                                                                                                                                 |
| `find`              | ReadRouteConfig              | `GET /:id` - Find single resource by ID.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `query`             | QueryRouteConfig             | `POST /query` - Query resources with filters.                                                                                                                                                                                                                                                                                                                                                                                                          |
| `aggregate`         | QueryRouteConfig             | `POST /aggregate` - Aggregate resources.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `create`            | RouteConfig                  | `POST /` - Create a new resource.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `update`            | RouteConfig                  | `PATCH /:id` - Update a resource (inherited by `replace`).                                                                                                                                                                                                                                                                                                                                                                                             |
| `replace`           | RouteConfig                  | `PUT /:id` - Replace a resource (inherits `update`).                                                                                                                                                                                                                                                                                                                                                                                                   |
| `delete`            | RouteConfig                  | `DELETE /:id` - Delete a resource.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `export`            | RouteConfig                  | `POST /export` - Export resources to CSV.                                                                                                                                                                                                                                                                                                                                                                                                              |
| `fileUpload`        | RouteConfig                  | `POST /:id/files` - Upload files to a resource.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fileDelete`        | RouteConfig                  | `POST /:id/delete-files` - Delete files from a resource.                                                                                                                                                                                                                                                                                                                                                                                               |
| `fileVersions`      | RouteConfig                  | `GET /:id/file-versions?name=` - List the versions of a file. Registered with `storage.versions.enabled` for a model with a field keeping versions.                                                                                                                                                                                                                                                                                                    |
| `fileVersionDelete` | RouteConfig                  | `POST /:id/delete-file-versions` - Delete versions of files, `latest` restoring the previous version (inherits `fileDelete`). Registered like `fileVersions`.                                                                                                                                                                                                                                                                                          |
| `seriesWrite`       | SeriesWriteRouteConfig       | `POST /:id/series`, `POST /series` - Write time series points ([timeseries.md](./timeseries.md)).                                                                                                                                                                                                                                                                                                                                                      |
| `seriesQuery`       | RouteConfig                  | `GET /:id/series`, `POST /series/query` - Query time series points.                                                                                                                                                                                                                                                                                                                                                                                    |
| `seriesDelete`      | RouteConfig                  | `POST /:id/delete-series` - Delete the time series points of a range.                                                                                                                                                                                                                                                                                                                                                                                  |
| `bulkCreate`        | BulkRouteConfig              | `POST /bulk` - Create many (with the `bulkCreate` action).                                                                                                                                                                                                                                                                                                                                                                                             |
| `bulkUpdate`        | BulkRouteConfig              | `PATCH /bulk` - Update many (with the `bulkUpdate` action).                                                                                                                                                                                                                                                                                                                                                                                            |
| `bulkReplace`       | BulkRouteConfig              | `PUT /bulk` - Replace many (with the `bulkReplace` action, inherits `bulkUpdate`).                                                                                                                                                                                                                                                                                                                                                                     |
| `bulkDelete`        | BulkRouteConfig              | `DELETE /bulk` - Delete many (with the `bulkDelete` action).                                                                                                                                                                                                                                                                                                                                                                                           |
| `events`            | ResourceEventsConfig         | The `create`, `update` and `delete` events exposed to the realtime connections (`{ actions, public?, roles?, permissions? }`, an action as an object `{ action, public?, roles?, permissions? }` with its own access), none unless set ([realtime.md](./realtime.md#resource-events)).                                                                                                                                                                 |
| `mcp`               | ResourceMcpConfig            | The actions exposed as tools of the MCP server of `@appweaver/mcp` (`{ actions, description?, exclude?, maxLimit?, public?, roles?, permissions? }`, `update` and `delete` only with `mcp.destructiveEnabled`), none unless set ([mcp.md](./mcp.md)).                                                                                                                                                                                                  |

### File and series routes

The routes of the file fields and of the time series fields are registered only when `actions` lists them, and only
for a model having such fields: `['crud', 'files']`, or a single one, `['find', 'query', 'fileVersions']`. A route
group without them, i.e. a read only one, has none, whatever the fields of its model. The routes of a view
(`view`) serve the files only when the view reads (`fileVersions`) or writes (`fileUpload`, `fileDelete`,
`fileVersionDelete`) every file field of the model, since these routes take any of them, and the time series routes
are never registered for a view.

```ts
export default createRoutes({
  modelName: 'Product',
  actions: ['crud', 'files', 'series'],
  fileUpload: { roles: ['Admin'] }
});
```

### Route defaults

`defaults` takes any route option and applies it to every route, unless the route sets the option itself. Caching
options reach only `find`, `query`, and `aggregate`, and `method` only `query` and `aggregate`. A route setting any of
`public`, `roles`, `permissions`, or `auth` inherits none of them from the defaults, and the same holds for
`recaptcha` and `recaptchaAction`, and for `turnstile` and `turnstileAction`.

```ts
export default createRoutes({
  modelName: 'Product',
  defaults: { roles: ['Admin'], cache: true, rateLimit: { max: 100 } },
  query: { public: true, cache: false } // public, not cached, rate limited
});
```

### Route config (all operations)

| Property          | Type                     | Default | Description                                                                                                                   |
| ----------------- | ------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `public`          | boolean                  | `false` | No authentication required, the user of valid credentials being known all the same (below).                                   |
| `roles`           | string[]                 | -       | Required roles (OR logic by default).                                                                                         |
| `permissions`     | string[]                 | -       | Required permissions (OR logic by default).                                                                                   |
| `auth`            | AuthType[]               | -       | Allowed authentication types: `'jwt'`, `'apiKey'`, `'basic'`.                                                                 |
| `rateLimit`       | RateLimitConfig \| false | -       | Per-operation rate limiting. `false` disables.                                                                                |
| `compress`        | boolean \| object        | config  | Response compression: `false`, or `{ threshold, encodings, levels }` over `server.compression`.                               |
| `timeout`         | integer                  | config  | Milliseconds the route may take, `0` for none, over `server.requestTimeout` (`503 REQUEST_TIMEOUT`).                          |
| `recaptcha`       | boolean                  | `false` | Require reCAPTCHA verification.                                                                                               |
| `recaptchaAction` | string                   | -       | Expected reCAPTCHA action name for score validation.                                                                          |
| `turnstile`       | boolean                  | `false` | Require Cloudflare Turnstile verification.                                                                                    |
| `turnstileAction` | string                   | -       | Expected Turnstile action name (enables the check).                                                                           |
| `errorCodes`      | ErrorCode[]              | -       | Codes the route responds with besides the framework ones (a service hook throws them), listed in its OpenAPI error responses. |

A `public` route serves anyone, and a request sending credentials to it is still authenticated: its policy receives the
signed-in user, and `null` for an anonymous request, so a public list can show a user their own drafts too. Credentials
it does not accept (an expired token) make the request anonymous instead of refusing it. `auth` limits the types it
reads, and `auth: []` reads none, i.e. for a route reading the `Authorization` header itself.

`roles`, `permissions` and `auth` are checked as described in [security.md](./security.md#authorization), and the
`errorCodes` are documented like the `errorResponses` of a custom route
([errors.md](./errors.md#documenting-the-errors-of-a-route)).

### Read route config (find, query, aggregate)

Extends RouteConfig with caching options (the global TTL and invalidation strategy are in [cache.md](./cache.md)):

| Property | Type              | Default | Description                                                                 |
| -------- | ----------------- | ------- | --------------------------------------------------------------------------- |
| `cache`  | boolean \| object | `false` | Cache the responses: `true`, or `{ scope, ttl, skipInvalidation }` (below). |

| `cache` option     | Type                                 | Default                                      | Description                                    |
| ------------------ | ------------------------------------ | -------------------------------------------- | ---------------------------------------------- |
| `scope`            | `'public'` \| `'user'` \| `'shared'` | `public` on a public route, `user` otherwise | Who an entry is served to (below).             |
| `ttl`              | number                               | `cache.defaultTtl`                           | Time to live in milliseconds.                  |
| `skipInvalidation` | boolean                              | `false`                                      | Skip the automatic invalidation on the writes. |

The scopes:

- `public`: a route without authentication (`public: true`), one entry for every anonymous request, and one per user for
  the requests sending credentials. Refused on an authenticated route, which would serve one user's response to another.
- `user`: an entry per user, the default of an authenticated route.
- `shared`: an authenticated route answering every user alike, one entry for all of them, served to every user the
  route lets in. A resource route accepts it only when neither the policy of its model (and of its `view`) nor the one
  of a model its responses include or count (and of the view a relation reads) has `readRestrictions` or `checkAccess`,
  failing at startup otherwise; a virtual field reading the
  current user must not be on it either. On a custom route the application is the judge.

The cache key of a resource route is built from the model, the route and the request (and the user in the `user`
scope, with the API key it authenticated with, whose scope may narrow its roles), so the invalidation of the model's
writes reaches it. A cached response replays only the headers describing its payload (`content-type`,
`content-disposition`, `content-language`, `etag`, `last-modified`, `cache-control`, `vary`); the others, such as the
CORS origin or the rate limit counters, are set again for every request. A custom `key`, with `modelName` and
`relations`, is an option of the `cache` of the custom routes of [`registerRoute`](#registerroute) only: it replaces
the request in the key, never the scope (the user in the `user` scope) nor the models evicting the entry.

### Query route config (query, aggregate)

Extends ReadRouteConfig with the HTTP methods of the route:

| Property | Type        | Default                                               | Description                                                   |
| -------- | ----------- | ----------------------------------------------------- | ------------------------------------------------------------- |
| `method` | QueryMethod | `RESOURCE_QUERY_METHOD` / `RESOURCE_AGGREGATE_METHOD` | `'post'` (config default), `'get'`, or `'get-post'` for both. |

The GET route takes the request body properties as query parameters: `filter` and `select` JSON-encoded, `sort` as a
field list or JSON object, the rest as plain values. It shares the settings and validation of the POST route.

```
GET /api/posts/query?filter={"viewCount":{"_gte":5}}&sort=-createdAt&size=20
```

Keep POST for large filters, since Node.js limits the request headers to 16 KB. With a string primary key, the id
`query` or `aggregate` can no longer be read through `GET /:id`.

### Update routes (update, replace)

Both routes share the input fields (the `update` operation config of the model), the policies, the `beforeUpdate`
and `afterUpdate` hooks, the cache invalidation, and the `update` event:

- `PATCH /:id` (`service.update`) updates the given fields (`<Model>Update`, all optional).
- `PUT /:id` (`service.replace`) replaces the resource (`<Model>Replace`, required fields as on create). Omitted fields
  are reset to their `default`, or `null` when optional. Hidden fields, files, and omitted optional relations stay
  untouched. The hooks receive the completed data, the reset fields included, so they see a replacement as an update
  of every field.

The `update` config applies to both routes, and `replace` overrides it for `PUT /:id` only, merged the same way as the
[route defaults](#route-defaults). Setting `replace` alone never affects `PATCH /:id`.

```ts
createRoutes({
  modelName: 'Product',
  update: { roles: ['Admin', 'Editor'], rateLimit: { max: 50 } },
  replace: { roles: ['Admin'] } // PUT: Admin only, same rate limit
});

createRoutes({
  modelName: 'Setting',
  actions: ['find', 'query', 'create', 'update', 'delete']
}); // PATCH only
createRoutes({
  modelName: 'Profile',
  actions: ['find', 'query', 'create', 'replace', 'delete']
}); // PUT only
```

### Optimistic concurrency (If-Match)

Without a precondition, the last of two concurrent updates of a field wins. A model with `updatedAt` (the default
audit fields) answers `find`, `create`, `update` and `replace` with an `ETag`, its `updatedAt` quoted
(`"2026-11-01T12:00:00.000Z"`). A client sending it back as `If-Match` on `PATCH`, `PUT` or `DELETE /:id` writes only
the version it read: a record changed since answers `412 RESOURCE_PRECONDITION_FAILED`, with the `updatedAt` it has
now in its details. `If-Match` also takes the `updatedAt` of the record as the client read it (with or without quotes),
a list of them, or `*` for any version. A weak tag (`W/"..."`) never matches, `If-Match` comparing the tags strongly
(RFC 9110). The write is made with the read `updatedAt` in its condition, so a concurrent write in between fails it
too. The header is optional: a request without it writes as before. The bulk routes ignore `If-Match`: a bulk write
has no precondition, so a client needing one writes the records one at a time.

```ts
const post = await client.post.find(1);
await client.post.update(
  { id: 1, title: 'Renamed' },
  { headers: { 'If-Match': post.updatedAt } } // 412 if someone changed the post since
);
```

In code, `update(id, data, { ifMatch })`, `replace` and `delete` take the same version (a `Date`, an ISO string or an
`ETag`). A model without `updatedAt` matches only `*`.

### Bulk routes (bulkCreate, bulkUpdate, bulkReplace, bulkDelete)

Registered when `actions` lists them (`bulkCreate`, `bulkUpdate`, `bulkReplace`, `bulkDelete`). Each bulk route
inherits the config of its single route (`create`, `update`, `replace`, `delete`) and takes `maxItems` (default `RESOURCE_BULK_MAX_ITEMS`, `2000`) and `returnRecords`
(default `RESOURCE_BULK_RETURN_RECORDS`, `true`).

`bulkReplace` inherits `update`, `replace`, then `bulkUpdate`, each overriding the previous one, and configures
`PUT /bulk` alone.
When `replace` and `bulkUpdate` set the same option group (i.e. `roles`), `bulkUpdate` wins for `PUT /bulk`, so set it
on `bulkReplace` to keep the replace one.

| Route          | Body                             | Service method       |
| -------------- | -------------------------------- | -------------------- |
| `POST /bulk`   | `[<Model>Create]`                | `bulkCreate(items)`  |
| `PATCH /bulk`  | `[{ id, data: <Model>Update }]`  | `bulkUpdate(items)`  |
| `PUT /bulk`    | `[{ id, data: <Model>Replace }]` | `bulkReplace(items)` |
| `DELETE /bulk` | `[id]`                           | `bulkDelete(ids)`    |

All items run in one transaction (`RESOURCE_BULK_TRANSACTION_TIMEOUT`, `5000` ms) through the single-item service method
(same policies, hooks, events, and cache invalidation). Any failure rolls back everything and returns that item's error;
success returns the array of records, each the same as its single route responds with (generated ids, defaults, virtual
fields), in the order of the items. With `returnRecords: false` it returns only `{ "success": true, "count": n }`
instead, for callers that ignore the records or refetch them anyway. The `after*` hooks run before the commit, so keep
side effects in resource events ([events.md](./events.md)). A bulk delete checks every id exists first, and skips ids
removed by an earlier cascade, leaving them out of the records (its `count` still includes them). A request counts once
for rate limiting.

```ts
createRoutes({
  modelName: 'Tag',
  actions: ['crud', 'bulkCreate', 'bulkDelete'],
  delete: { roles: ['Admin'] },
  bulkCreate: { roles: ['Admin'] },
  bulkDelete: { maxItems: 500, returnRecords: false } // inherits roles: ['Admin']
});
```

### Rate limit config

```ts
const config = {
  rateLimit: {
    max: 100,
    timeWindow: 60000,
    allowList: ['127.0.0.1'],
    keyGenerator: (req) => req.ip,
    secure: true
  }
};
```

| Property       | Type                         | Description                                                                         |
| -------------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| `max`          | number \| function           | Maximum requests per time window. Function: `(req, key) => number`.                 |
| `timeWindow`   | number \| string \| function | Window duration in ms. Function: `(req, key) => number`.                            |
| `allowList`    | string[] \| function         | IPs exempt from limiting. Function: `(req, key) => boolean`.                        |
| `keyGenerator` | function                     | Custom key generator. Signature: `(req) => string \| number`.                       |
| `secure`       | boolean                      | Respond `503 MEMORY_UNAVAILABLE` while Redis is down (login, OTP, expensive calls). |
| `skipOnError`  | boolean                      | Skip the limit while Redis is down, overriding the config and `secure`.             |

The limit counts a request before its authentication. One with a function (`keyGenerator`, `max`, `timeWindow`,
`allowList`) counts it afterwards, so the function may read the user (`currentAuthUser()`), and the requests the
authentication refuses are not counted.

---

## createPolicy

Creates row-level security policies for a resource. The service layer evaluates the policy on every CRUD operation to
enforce fine-grained authorization beyond static role/permission checks (see
[security.md](./security.md#authorization-check-order) for where it runs among them).

```ts
import { createPolicy } from '@appweaver/data';

export default createPolicy({
  modelName: 'Product',
  checkAccess: (user, resource, action) => resource.status === 'Draft',
  readRestrictions: (user, resource, action) => ({
    enabled: true
  }),
  files: {
    photo: { accessType: 'public' }
  }
});
```

### Configuration

```ts
function createPolicy(
  config: ResourcePolicyConfig,
  options?: { override?: boolean } // override: replace the one defined for the model (default: false)
) {}
```

| Property            | Type                                  | Description                                                                                                                                                                                                                   |
| ------------------- | ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modelName`         | string                                | Model name to bind this policy to (required).                                                                                                                                                                                 |
| `checkAccess`       | `(user, resource, action) => boolean` | Dynamic access check against a resource instance. Return `true` to allow, `false` to deny.                                                                                                                                    |
| `readRestrictions`  | `(user, resource, action) => filter`  | Returns a Prisma filter object applied to all read queries (find, query, aggregate). Restricts which records are visible.                                                                                                     |
| `writeRestrictions` | `(user, resource, action) => data`    | Returns data to merge or validate on create/update operations.                                                                                                                                                                |
| `files`             | Record\<string, FilePolicy>           | Per-file field access policy.                                                                                                                                                                                                 |
| `events`            | `(user, event) => boolean`            | Returns `false` to keep a resource event from the realtime connection of a user, replacing the default `checkAccess` of a `find` and the matching of the `readRestrictions` ([realtime.md](./realtime.md#the-events-policy)). |

**Action types**: `'find'`, `'query'`, `'aggregate'`, `'create'`, `'update'`, `'delete'`

Every policy callback may be `async` (return a promise), e.g. to look up a team membership in the database. The
`user` is `null` for an unauthenticated request.

**Deny an anonymous request explicitly**: `null` and `{}` of `readRestrictions` restrict nothing, and Prisma ignores a
condition holding `undefined`, so `!user ? null : ...` and `{ customerId: user?.id }` show every record to a request
without a user. A route requiring a sign-in does not cover it: the records are reached through the relations, the
filters and the counts of a public model too. Return a filter matching nothing:

```ts
readRestrictions: (user) => {
  if (!user) {
    return { id: { in: [] } };
  }
  return hasRole(user, 'Admin') ? {} : { customerId: user.id };
},
checkAccess: (user, order) =>
  !!user && (hasRole(user, 'Admin') || order.customerId === user.id)
```

The `readRestrictions` of a model also apply where another model includes its records (`output.type: 'always'` or
`'single'`), called with the `query` action: a list relation and its count read only the records they let the user
read, and a single relation they hide is `null` (matched in memory, or with one query per related model for a
relation filter). Its `checkAccess` is not called for the included records. A filter through a relation matches the
records they let the user read only, at every level: `author.posts._some.status` quantifies over the posts the user
reads, so it cannot tell the hidden ones apart, and `_every` holds for those. A relation reading its records through a
view (`output.view`) applies the `readRestrictions` of the policy of that view too
(`createPolicy({ modelName: 'User', view: 'public' })`), in its list, count, single record, filter and resource events.

### File policy

| Property     | Type                                       | Default       | Description                                                                                      |
| ------------ | ------------------------------------------ | ------------- | ------------------------------------------------------------------------------------------------ |
| `accessType` | `'public'` \| `'protected'` \| `'private'` | `'protected'` | File access level. `public` = anyone, `protected` = authenticated users, `private` = owner only. |
| `canAccess`  | `(user, resource, file) => boolean`        | -             | Custom access check for reading files.                                                           |
| `canCreate`  | `(user, resource, file) => boolean`        | -             | Custom access check for uploading files.                                                         |
| `canDelete`  | `(user, resource, file) => boolean`        | -             | Custom access check for deleting files.                                                          |

The file checks may be `async` too, and run with a `null` user when the upload or delete route is public, so a policy
can allow unauthenticated uploads. They run besides the resource policy: the routes changing the files of a record
(`POST /:id/files`, `POST /:id/delete-files`, `POST /:id/delete-file-versions`) find it with
`ResourceService.findForUpdate`, under the `readRestrictions` and the `checkAccess` of the `update` action, so a user
who can only read a record gets `404` (or `403`) and cannot change its files. A custom route or flow writing files with
`FileService` calls `findForUpdate(id)` itself.

### Skipping the policies

The policies apply to the calls of a request (HTTP, realtime, MCP) and to the calls run with `runAs(user, fn)`. The
application's own calls, outside of a request and of `runAs` (a queue worker, a scheduled job, a seeder, a task, a
test calling a service), run as the system: the access checks, the read and write restrictions and the file checks are
skipped (`isSystemCall()` of `@appweaver/core`), so a policy receives a `null` user only for an anonymous request, or
for `runAs(null, fn)`. To apply the policies of a user in a job, run it with `runAs(user, fn)`, which applies them
even inside `withoutPolicies`, and `runAsSystem(fn)` of `@appweaver/core` runs a function as the application again,
outside of the auth context of the call.

Inside a request, code acting on behalf of the system rather than the requesting user, such as a custom flow, runs
resource and file service calls with `withoutPolicies`. The service hooks, validation, events, and cache invalidation
still run. The framework's own authentication flows (login, sign-up, logout, password change, 2FA, email verification,
and OAuth2 account linking) use it, so a policy on the auth model never blocks them.

```ts
import { injectService } from '@appweaver/core';
import { withoutPolicies } from '@appweaver/data';

const pending = await withoutPolicies(() =>
  injectService('Order').query({ filter: { status: 'Pending' } })
);
```

The internal access covers every call made while the function runs, including the calls made by the service hooks,
until a `runAs(user, fn)` inside it. `arePoliciesSkipped()` tells whether the current call runs with it, or as the
system. Both are exported by `@appweaver/core` too.

A test calling a service directly is the application's own call, so it skips the policies too. A test file of the
policies calls `runTestsAsAnonymous()` of `@appweaver/testing` once at its top level: every `test` and `it` (with
`.only`, `.skip` and `.each`) then runs as an anonymous request (`runAs(null, ...)`), a test sets its user with
`runAs(user, fn)`, and one of the application's own calls runs it in `runAsSystem(fn)`. It replaces the `test` and `it`
globals of Jest or Vitest (with `globals: true`), and throws without them: Bun gives them to the test files alone, so
there each test runs its calls in `runAs(null, fn)` itself.

```ts
import { injectService, runAs } from '@appweaver/core';
import { runTestsAsAnonymous } from '@appweaver/testing';

runTestsAsAnonymous();

const admin = { id: 1, email: 'admin@example.com', roles: [adminRole] };

test('hides the drafts from an anonymous user', async () => {
  await expect(injectService('Post').query({})).resolves.toMatchObject({
    total: 1
  });
  await expect(
    runAs(admin, () => injectService('Post').query({}))
  ).resolves.toMatchObject({ total: 2 });
});
```

---

## Extending a model defined elsewhere

A model, service, policy or routes is defined once per model name: a second `createModel`, `createService`,
`createPolicy` or `createRoutes` under a taken name fails at startup with `CONTEXT_DEFINITION_DUPLICATE`, naming the
files of both (`{ override: true }`, the options of the factory, replaces the first one entirely). A model of the framework or of a
module (`ApiKey`, `File`, `Role`, `AuditLog`, ...) is extended instead, from a file the loaders find like any resource
(`src/resources/api-key/model.ts`, `service.ts`, `policy.ts`, `routes.ts`):

```ts
import { extendModel, extendPolicy, extendService } from '@appweaver/data';
import { extendRoutes } from '@appweaver/web';

// model.ts: new fields must be optional or have a default, since the framework creates these records
export default extendModel('ApiKey', {
  scalars: { label: { type: 'string', required: false } },
  index: ['label'],
  read: { omit: ['createdById'] }
});

// service.ts: the hooks run after the ones of the framework
export default extendService('ApiKey', {
  afterCreate: async (key) => notifyOwner(key)
});

// policy.ts: both policies must allow, so an extension never loosens the framework's
export default extendPolicy('ApiKey', {
  checkAccess: (user) => !!user && hasRole(user, 'Integrator')
});

// routes.ts: merged option by option over the framework's routes
export default extendRoutes('ApiKey', {
  defaults: { roles: ['Admin', 'Integrator'] }
});
```

| Function        | Merges                                                                                                                                                                                                                                                                                       |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extendModel`   | Field by field: a new field is added (optional or with a default), the options of an existing one overridden (its `type` never changes); `index` and `unique` added; the `omit`/`pick` lists, the update `operations` and the `export` merged; `tenant` replaced. A field cannot be removed. |
| `extendService` | The hooks run after the ones of the service (before and after hooks alike); `textSearch` replaces its own. Without a service, the model gets one with the hooks.                                                                                                                             |
| `extendPolicy`  | `checkAccess`, `events` and the file and series checks must all pass; the `readRestrictions` of both apply (`AND`); the `writeRestrictions` of the extended policy win. Without a policy, the extension is the policy.                                                                       |
| `extendRoutes`  | `defaults` and the config of every route merged option by option; `actions`, `path`, `mcp` and `events` replaced. Without routes (i.e. the key routes off), nothing is registered and a warning is logged: `createRoutes` creates routes.                                                    |

The extensions apply once every resource is loaded, in the order they were declared, so the files of the application
extend the models of the modules loaded after them. An extension of a model the application does not have (i.e. of
`ApiKey` with `security.apiKey.enabled` off) is skipped with a warning. The auth model keeps `createAuthModel`.

---

## registerRoute

Registers a custom Fastify route handler outside the resource system. Use this for endpoints that don't map to a
standard CRUD resource. Its `body`, `querystring` and `params` schemas reject undeclared properties, unless an object
sets `additionalProperties` explicitly (see the custom route section of SKILL.md).

```ts
import { registerRoute, Router } from '@appweaver/web';
import { Type } from 'typebox';

registerRoute(
  async function (router: Router) {
    router.get('/search-result', {
      schema: {
        summary: 'Sample search result response route',
        response: { 200: Type.Ref('SearchResult') }
      },
      handler: async () => {
        return { message: 'Hello, world!' };
      }
    });
  },
  { public: true, cache: { ttl: 15000 } }
);
```

### Config options

| Property          | Type                     | Description                                                                                            |
| ----------------- | ------------------------ | ------------------------------------------------------------------------------------------------------ |
| `exclude`         | boolean                  | Skip the registration of a file or series route, though `actions` lists it.                            |
| `public`          | boolean                  | No authentication required.                                                                            |
| `roles`           | string[]                 | Required roles.                                                                                        |
| `permissions`     | string[]                 | Required permissions.                                                                                  |
| `auth`            | AuthType[]               | Allowed authentication types.                                                                          |
| `rateLimit`       | RateLimitConfig \| false | Rate limiting configuration.                                                                           |
| `compress`        | boolean \| object        | Response compression: `false`, or `{ threshold, encodings, levels }` over `server.compression`.        |
| `timeout`         | integer                  | Milliseconds the route may take, `0` for none, over `server.requestTimeout`.                           |
| `recaptcha`       | boolean                  | Require reCAPTCHA verification.                                                                        |
| `recaptchaAction` | string                   | Expected reCAPTCHA action.                                                                             |
| `turnstile`       | boolean                  | Require Cloudflare Turnstile verification.                                                             |
| `turnstileAction` | string                   | Expected Turnstile action.                                                                             |
| `cache`           | boolean \| object        | Cache the responses: `true`, or `{ scope, ttl, key, skipInvalidation, modelName, relations }`.         |
| `apiPrefix`       | boolean                  | Register under `server.apiPrefix` (`true`), or at the root (`false`, like the auth and health routes). |

The error codes a custom route responds with are listed in its `errorResponses`, see
[errors.md](./errors.md#documenting-the-errors-of-a-route).

---

## registerModel

Registers a custom TypeBox schema as a named model in the schema registry. Registered models can be referenced using
`Type.Ref('ModelName')` in route schemas.

```ts
import { registerModel } from '@appweaver/web';
import { Nullable } from '@appweaver/common';
import { Type } from 'typebox';

registerModel(
  Type.Object(
    {
      id: Type.Integer(),
      title: Type.String({ example: 'My Title' }),
      description: Nullable(Type.String({ maxLength: 512 })),
      score: Type.Number({ minimum: 0, maximum: 1 })
    },
    { $id: 'SearchResult' } // The preferred way for naming the model
  ),
  'SearchResult' // Model name can be overridden as a second optional argument
);
```

| Parameter | Type    | Description                                                  |
| --------- | ------- | ------------------------------------------------------------ |
| `schema`  | TObject | TypeBox object schema definition.                            |
| `name`    | string? | Override schema name identifier for `Type.Ref()` references. |

The server keeps one copy of every registered schema, shared by all its routes and plugins. Treat a schema read with
`server.getSchema(id)` or `server.getSchemas()` as read-only: changing it in place changes it for every route of the
server, and not for the validators already compiled. To derive a variant, copy it first (`structuredClone`, or a new
TypeBox schema) and register the copy under its own `$id`.

---

## registerPlugin

Registers a custom Fastify plugin. Plugins are wrapped with `fastify-plugin` so their decorators and hooks are scoped to
the entire server instance.

```ts
import { registerPlugin } from '@appweaver/web';

registerPlugin(
  'audit-log',
  async (server) => {
    server.addHook('onResponse', async (request, reply) => {
      logger.info(`${request.method} ${request.url} -> ${reply.statusCode}`);
    });
  },
  ['other-plugin'] // optional dependencies
);
```

| Parameter      | Type                                | Description                                           |
| -------------- | ----------------------------------- | ----------------------------------------------------- |
| `name`         | string                              | Plugin name (used for dependency resolution).         |
| `plugin`       | `(server) => void \| Promise<void>` | Fastify plugin function.                              |
| `dependencies` | string[]                            | Optional list of plugin names this plugin depends on. |

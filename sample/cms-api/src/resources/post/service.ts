import { createService } from '@appweaver/data';

export default createService({
  modelName: 'Post',
  beforeUpdate: (_, data) => {
    if (data.status === 'Published' && !data.publishedAt) {
      data.publishedAt = new Date();
    }
  },
  // The words of the title, the excerpt and the content, matched with the full-text index of the database
  textSearch: {
    mode: 'fts',
    fields: ['title', 'excerpt', 'content']
  }
});

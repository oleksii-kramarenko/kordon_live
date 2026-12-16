import { defineCollection } from 'astro:content';
import { file } from 'astro/loaders';
import { checkpointSchema, corridorSchema } from './lib/schemas.ts';

// Validated at build time: an invalid record in either JSON file fails `astro build`.
const checkpoints = defineCollection({
  loader: file('src/data/checkpoints.json'),
  schema: checkpointSchema,
});

const corridors = defineCollection({
  loader: file('src/data/corridors.json'),
  schema: corridorSchema,
});

export const collections = { checkpoints, corridors };

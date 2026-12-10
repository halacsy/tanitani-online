import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { getAllArticles } from '../lib/content.ts'
import { comparableSlug } from '../lib/slug.mjs'

const articles = getAllArticles()
assert(articles.length > 0, 'Missing public article source')
const exact = Object.fromEntries(articles.map(article => [article.slug, article.slug]))
const groups = Map.groupBy(articles, article => comparableSlug(article.slug))
const comparable = Object.fromEntries([...groups]
  .filter(([key, matches]) => key && matches.length === 1)
  .map(([key, matches]) => [key, matches[0].slug]))
writeFileSync('.open-next/article-slugs.json', JSON.stringify({ exact, comparable }))
console.log(`Cloudflare routing: ${articles.length} article slugs`)

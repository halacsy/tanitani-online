import { notFound, redirect } from 'next/navigation'
import { getAllArticles, getArticleBySlug } from '@/lib/content'
import { getAllArchivePages, getCurrentPageHref, getArchivePageBySlug } from '@/lib/pages'

export const generateStaticParams = process.env.CLOUDFLARE_BUILD ? () => {
  const records = [...getAllArticles(), ...getAllArchivePages()]
  return [...new Set(records.map(record => record.slug).filter(slug => !slug.includes('/')))]
    .map(legacy => ({ legacy }))
} : undefined

interface Props {
  params: Promise<{ legacy: string }>
}

export default async function LegacyRoute({ params }: Props) {
  const { legacy } = await params
  const article = getArticleBySlug(legacy)
  if (article) redirect(`/cikkek/${article.slug}`)

  const page = getArchivePageBySlug(legacy)
  if (page) redirect(getCurrentPageHref(page.slug) ?? `/archivum/${page.slug}`)

  notFound()
}

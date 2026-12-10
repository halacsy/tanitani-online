import { notFound, redirect } from 'next/navigation'
import { getAllArticles, getArticleById } from '@/lib/content'
import { getAllArchivePages, getCurrentPageHref, getArchivePageById } from '@/lib/pages'

export const generateStaticParams = process.env.CLOUDFLARE_BUILD ? () => {
  const records = [...getAllArticles(), ...getAllArchivePages()]
  return [...new Set(records.filter(record => record.id > 0).map(record => String(record.id)))]
    .map(id => ({ id }))
} : undefined

interface Props {
  params: Promise<{ id: string }>
}

export default async function DrupalNodeRoute({ params }: Props) {
  const id = Number.parseInt((await params).id, 10)
  if (!Number.isInteger(id)) notFound()

  const article = getArticleById(id)
  if (article) redirect(`/cikkek/${article.slug}`)

  const page = getArchivePageById(id)
  if (page) redirect(getCurrentPageHref(page.slug) ?? `/archivum/${page.slug}`)

  notFound()
}

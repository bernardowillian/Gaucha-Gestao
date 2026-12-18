import { client } from '../../../core/client'
import { rpc } from '../api'
import { completeFiles, multipart, OpeningRejected, upload, uploadIntent, uploadMetadata, type UploadIntent } from '../upload'
import { batches } from './bridge'
import type { UploadStatus } from './api'

export async function uploadImport(
  data: FormData,
  onStatus: (status: UploadStatus) => void,
  version: number,
  batchVersion?: number,
) {
  const id = String(data.get('campaign_id'))
  const actor = (await client?.auth.getSession())?.data.session?.user.id
  if (!actor) throw new Error('Sessão indisponível.')
  const storage = 'sat06-upload:' + actor + ':' + id
  const pending: UploadIntent | undefined = JSON.parse(sessionStorage.getItem(storage) ?? 'null') ?? undefined
  const controller = new AbortController()
  const [research] = await rpc('sat04_researches', { p_research: id })
  const target = data.get('complement_batch_id')
  const batch = target ? (await batches(id, controller.signal)).find((b) => b.id === target) : undefined
  if (!research || (target && !batch) || (pending && (pending.batch?.id ?? null) !== target))
    throw new Error('Confira a pesquisa e o lote do envio anterior.')
  const files = data.getAll('files').filter((f): f is File => f instanceof File)
  const body = multipart(files)
  const intent = await uploadIntent(
    { ...research, version },
    files,
    batch && { ...batch, version: batchVersion ?? batch.version },
    pending,
    uploadMetadata(data, files.length),
  )
  sessionStorage.setItem(storage, JSON.stringify(intent))
  try {
    if (!pending || !(await rpc('sat06_upload_receipt', { p_research: id, p_request: intent.key })).length)
      await upload(
        intent,
        body,
        (p) => onStatus({ phase: 'sending', percent: p === null ? null : p * 100 }),
        controller.signal,
      )
  } catch (e) {
    if (!pending && e instanceof OpeningRejected) sessionStorage.removeItem(storage)
    throw e
  }
  onStatus({ phase: 'validating', counts: null })
  const receipt = await rpc('sat06_upload_receipt', { p_research: id, p_request: intent.key })
  const confirmed = receipt.flatMap((r) =>
    r.ordinal !== null && r.state !== 'unresolved' ? [{ ordinal: r.ordinal, status: r.state }] : [],
  )
  if (receipt.some(r => r.metadata && (
    r.metadata.batch_name !== intent.metadata?.batch_name ||
    r.metadata.expected_sheets !== intent.metadata?.expected_sheets ||
    JSON.stringify(r.metadata.reference_pages ?? {}) !== JSON.stringify(intent.metadata?.reference_pages ?? {})
  ))) throw new Error('Metadados divergentes do recibo.')
  if (!completeFiles(confirmed, intent.count))
    throw new Error('Recibo incompleto. Consulte a reconciliação antes de repetir.')
  if (confirmed.every(r => r.status === 'duplicate')) {
    // Sem original novo não há criação de lote. O recibo terminal libera a intenção.
    sessionStorage.removeItem(storage)
    throw new Error('PDF já importado. Confira os documentos antes de prosseguir.')
  }
  const row = (await batches(id, controller.signal)).find((b) => b.id === receipt[0].batch_id)
  if (!row) throw new Error('Lote indisponível. Consulte a reconciliação.')
  sessionStorage.removeItem(storage)
  if (confirmed.some((r) => r.status === 'duplicate'))
    throw new Error('PDF já importado. Confira o lote e os documentos confirmados antes de prosseguir.')
  return { ...row, pages: row.pages_found }
}

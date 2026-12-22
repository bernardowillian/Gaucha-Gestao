import { formatNumber } from './format'

export type FormNumbering = { position: number; total: number }

export function FormIdentification({ id, numbering }: { id: string; numbering?: FormNumbering }) {
  return <span className="form-identification">
    {numbering && <strong title="A posição é calculada pela ordem dos IDs na pesquisa e pode mudar com exclusões.">
      Formulário na pesquisa: {formatNumber(numbering.position)} de {formatNumber(numbering.total)}
    </strong>}
    <small>ID interno: {id}</small>
  </span>
}

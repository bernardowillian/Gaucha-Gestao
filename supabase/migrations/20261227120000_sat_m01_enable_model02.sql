-- SAT-M01 PR 2: libera o Modelo 02, com a seleção, a revisão e os resultados na interface.
-- Só muda a disponibilidade. Nenhuma pesquisa, resposta ou recibo é alterado.
-- Correção adiante: nova migration com available=false impede novas escolhas e preserva os registros.
begin;

do $$
begin
  if (select count(*) from satisfaction.indicators where model = 'modelo_02') <> 10 then
    raise exception 'Catálogo do Modelo 02 incompleto';
  end if;
  update satisfaction.form_models set available = true where code = 'modelo_02';
  if not found then
    raise exception 'Modelo 02 ausente; aplique antes a fundação da SAT-M01';
  end if;
end $$;

commit;

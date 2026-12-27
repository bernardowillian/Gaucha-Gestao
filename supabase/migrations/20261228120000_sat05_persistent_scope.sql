begin;

-- Admite registrar a etapa administrativa do ambiente persistente autorizado.
-- Não concede acesso, não habilita o processamento e não altera DEV nem CI.
alter table satisfaction_control.platform_changes
  drop constraint platform_changes_scope_check,
  add constraint platform_changes_scope_check
    check (scope in ('local_dev','disposable_ci','persistent_c30'));

commit;

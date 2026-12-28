"""Classifica migrations pendentes antes de aplicá-las sobre dados persistentes, sem backup restaurável.

Lista de permissões: o que não for reconhecido como seguro é risco. Não substitui a revisão da PR;
o corpo de funções não é analisado.

  aditiva  o código anterior continua funcionando. Retorno de código permitido.
  adiante  preserva registros, mas muda comportamento existente. Só se corrige adiante.
  risco    pode alterar ou perder dados, ou não é reconhecida. Recusada.
"""
import re

ADDITIVE, FORWARD, RISK = "aditiva", "adiante", "risco"
ORDER = (ADDITIVE, FORWARD, RISK)
NAME = r'((?:[a-z_0-9]+\.)?[a-z_0-9]+)'
TOKEN = re.compile(r"""--[^\n]*|/\*.*?\*/|'(?:''|[^'])*'|"(?:""|[^"])*"|(\$[a-z_0-9]*\$).*?\1|;|[^-/'"$;]+|.""",
                   re.S | re.I)


def statements(source):
    """Comandos de topo, em minúsculas, sem comentários e com textos e corpos substituídos por ''."""
    current = []
    for match in TOKEN.finditer(source):
        token = match[0]
        if token == ";":
            yield " ".join("".join(current).lower().split())
            current = []
        elif token.startswith(("--", "/*")):
            current.append(" ")
        elif token.startswith(("'", "$")) and len(token) > 1:
            current.append("''")
        else:
            current.append(token.replace('"', ""))
    rest = " ".join("".join(current).lower().split())
    if rest:
        yield rest


def split_actions(text):
    depth, current, result = 0, "", []
    for char in text:
        depth += {"(": 1, ")": -1}.get(char, 0)
        if char == "," and depth == 0:
            result.append(current.strip())
            current = ""
        else:
            current += char
    return [*result, current.strip()]


def classify_statement(text, created, granted):
    def match(pattern):
        return re.match(pattern, text)

    if not text or match(r"(begin|commit)$|(set|reset) |notify |comment on |create role "):
        return ADDITIVE
    found = match(r"create (?:unlogged )?table (?:if not exists )?" + NAME)
    if found:
        created.add(found[1])
        return ADDITIVE
    found = match(r"create (?:materialized view|view|function|type|sequence|schema) (?:if not exists )?" + NAME)
    if found:
        created.add(found[1])
        return ADDITIVE
    if match(r"create or replace (function|view) "):
        return FORWARD
    found = match(r"create (unique )?index\b.*? on (?:only )?" + NAME)
    if found:
        return ADDITIVE if not found[1] or found[2] in created else FORWARD
    found = match(r"create (?:constraint )?(?:policy|trigger) .*? on " + NAME)
    if found:
        return ADDITIVE if found[1] in created else FORWARD
    found = match(r"alter table (?:if exists )?(?:only )?" + NAME + r" (.*)$")
    if found:
        if found[1] in created:
            return ADDITIVE
        worst = ADDITIVE
        for action in split_actions(found[2]):
            if re.match(r"add column ", action):
                if " not null" in action and " default " not in action:
                    return RISK
            elif re.match(r"(add constraint|enable row level security|force row level security)", action):
                worst = FORWARD
            else:
                return RISK
        return worst
    found = match(r"alter (?:function|type|sequence|view) " + NAME)
    if found:
        return ADDITIVE if found[1] in created else FORWARD
    found = match(r"grant ([a-z_0-9, ]+) to ([a-z_0-9]+)")
    if found and " on " not in text:
        granted.add((found[1].strip(), found[2]))
        return ADDITIVE
    if match(r"grant "):
        return ADDITIVE
    found = match(r"revoke ([a-z_0-9, ]+) from ([a-z_0-9]+)")
    if found and " on " not in text:
        return ADDITIVE if (found[1].strip(), found[2]) in granted else FORWARD
    found = match(r"revoke .*? on (?:(?:table|function|schema|sequence|type) )?" + NAME)
    if found:
        return ADDITIVE if found[1] in created else FORWARD
    if match(r"insert into ") and " do update" not in text:
        return ADDITIVE
    return RISK


def classify(files):
    """Devolve {nome do arquivo: (classe, primeiros comandos que a determinaram)} do lote pendente."""
    created, granted, result = set(), set(), {}
    for file in files:
        found = [(classify_statement(text, created, granted), text[:60]) for text in statements(file.read_text())]
        worst = max((kind for kind, _ in found), key=ORDER.index, default=ADDITIVE)
        reasons = [text for kind, text in found if kind == worst and kind != ADDITIVE][:3]
        result[file.name] = (worst, reasons)
    return result

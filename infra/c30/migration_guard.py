"""Triagem auxiliar das migrations pendentes. Não prova segurança nem compatibilidade.

Não substitui a revisão técnica do SQL nem a autorização do mantenedor por arquivo e SHA.
Só os comandos de topo e o texto dos blocos `do` são lidos; o que uma função faz quando é
chamada não é analisado.

  aditiva     só formas reconhecidas, sem execução de código. O código anterior pode voltar.
  adiante     compatibilidade não garantida ou não analisável. Exige decisão específica e
              não admite retorno de código.
  destrutiva  remove ou reescreve dados de forma reconhecível, ou impede a leitura do
              arquivo. Recusada, sem contorno.
"""
import re

ADDITIVE, FORWARD, DESTRUCTIVE = "aditiva", "adiante", "destrutiva"
ORDER = (ADDITIVE, FORWARD, DESTRUCTIVE)
NAME = r'((?:[a-z_0-9]+\.)?[a-z_0-9]+)'
# A ordem importa: E'...' antes de palavra, e palavra (que aceita `$`) antes de texto `$tag$`.
TOKEN = re.compile(
    r"""--[^\n]*|/\*.*?\*/|e'(?:\\.|''|[^'\\])*'|'(?:''|[^'])*'|"(?:""|[^"])*"|[^\W\d][\w$]*"""
    r"""|(\$(?:[^\W\d]\w*)?\$).*?\1|;|[^-/'"$;\w]+|.""", re.S | re.I)
LOSS = re.compile(
    r"\bdelete\s+from\b|\bthen\s+delete\b"
    r"|\btruncate\s+(?:table\s+)?(?!on\b)[\w%?]"
    r"|\bdrop\s+(?:table|schema|column|attribute|type|database|sequence|materialized|extension|role|user|owned"
    r"|domain|foreign)\b"
    r"|\balter\s+table\b[^;]*?[\s,]drop\s+(?!constraint\b|default\b|not\s+null\b|identity\b|expression\b)"
    r"|\balter\s+table\b[^;]*?\balter\s+(?:column\s+)?[\w.?]+\s+(?:set\s+data\s+)?type\b"
    r"|\bdrop\b[^;]*(?<!on delete )(?<!on update )\bcascade\b")  # `on delete cascade` não remove nada.
LITERAL = r"(?:''(?:::[a-z_.]+)?|-?\d+(?:\.\d+)?|true|false|null|now\(\)|gen_random_uuid\(\))"
ROW = rf"\( ?{LITERAL}(?: ?, ?{LITERAL})* ?\)"
COLUMNS = r"\([a-z_0-9, ]+\)"
INSERT = (rf"insert into {NAME} ?(?:{COLUMNS} ?)?values ?{ROW}(?: ?, ?{ROW})*"
          rf"(?: on conflict(?: ?{COLUMNS})? do nothing)?$")
COLUMN = (r"add column (?:if not exists )?[a-z_0-9]+ [a-z_][a-z_0-9.]*"
          r"(?: precision| varying| with time zone| without time zone)?(?: ?\([0-9, ]+\))?(?:\[\])*"
          rf"(?: not null| null| default {LITERAL})*$")
APPLICATION = {"authenticated", "service_role"}
# Identificador entre aspas que não vale o mesmo sem elas (espaço, maiúscula, símbolo): vira "?",
# que nenhum padrão de nome reconhece.
PLAIN_QUOTED = re.compile(r'"([a-z_][a-z_0-9]*)"')
CONTROL = re.compile(r"(begin|commit|end|rollback|abort|start transaction|savepoint|release|prepare transaction)\b")


def statements(source):
    """(comando em minúsculas, sem comentários e com textos como '', textos originais)."""
    current, texts = [], []

    def flush():
        return " ".join("".join(current).lower().split()), texts

    for match in TOKEN.finditer(source):
        token = match[0]
        if token == ";":
            yield flush()
            current, texts = [], []
        elif token.startswith("--"):
            current.append(" ")
        elif token.startswith("/*"):
            # O PostgreSQL aninha comentários; este leitor não. A barra invertida marca o comando como ilegível.
            current.append(" \\ " if "/*" in token[2:] else " ")
        elif len(token) > 1 and (token[0] in "'$" or token[:2].lower() == "e'"):
            current.append("''")
            texts.append(token[len(match[1]):-len(match[1])] if match[1] else token[token.index("'") + 1:-1])
        elif len(token) > 1 and token.startswith('"'):
            plain = PLAIN_QUOTED.fullmatch(token)
            current.append(plain[1] if plain else "?")
        else:
            current.append(token)
    if "".join(current).strip():
        yield flush()


def code(body):
    """Corpo de um bloco `do` sem comentários, mantendo os textos: SQL dinâmico também é lido."""
    kept = [" " if token[0].startswith(("--", "/*")) else token[0] for token in TOKEN.finditer(body)]
    return " ".join("".join(kept).lower().replace('"', "").split())


def single_transaction(source):
    """Um bloco `do` sozinho ou `begin; …; commit;`, sem outro controle de transação em parte alguma."""
    found = [text for text, _ in statements(source) if text]
    if len(found) == 1:
        return bool(re.match(r"do\b", found[0]))
    return (len(found) > 1 and found[0] == "begin" and found[-1] == "commit"
            and not any(CONTROL.match(text) for text in found[1:-1]))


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


def classify_statement(text, texts, created):
    """`created` guarda (tipo, nome) do que o próprio lote cria com certeza (sem `if not exists`)."""
    def match(pattern):
        return re.match(pattern, text)

    def new(kind, name):
        return ADDITIVE if (kind, name) in created else FORWARD

    if not text:
        return ADDITIVE
    if "\\" in text or "standard_conforming_strings" in text:  # Meta-comando do psql ou leitura não confiável.
        return DESTRUCTIVE
    if match(r"do\b"):
        return DESTRUCTIVE if any(LOSS.search(code(body)) for body in texts) else FORWARD
    if LOSS.search(text):
        return DESTRUCTIVE
    # search_path muda o alvo dos nomes sem schema: não é tratado como inócuo.
    if match(r"(begin|commit)$|notify |comment on |set (local )?(lock_timeout|statement_timeout"
             r"|client_min_messages)\b"):
        return ADDITIVE
    if match(r"create role [a-z_0-9]+( with)?( (nologin|noinherit|nocreaterole|nocreatedb|noreplication"
             r"|nobypassrls|nosuperuser|connection limit \d+))*$"):
        return ADDITIVE
    found = match(r"create (?:unlogged )?table (if not exists )?" + NAME + r" ?\(")
    # Criar a partir de consulta executa código; partição e herança alteram a tabela existente.
    if found and not re.search(r"\bas[ (]*(select|with|values|table|execute)\b|\binherits\b|\bpartition of\b", text):
        if not found[1]:
            created.add(("relation", found[2]))
        return ADDITIVE
    found = match(r"create (function|procedure) " + NAME)
    if found:
        # Nome já existente ganha outra assinatura, que pode tornar ambígua a chamada antiga.
        # Só é comprovadamente novo num schema criado pelo próprio lote.
        schema, dot, _ = found[2].partition(".")
        if not dot or ("schema", schema) not in created:
            return FORWARD
        created.add(("function", found[2]))
        return ADDITIVE
    found = match(r"create (view|type|sequence|schema) (if not exists )?" + NAME)
    if found:
        if not found[2]:
            created.add(({"view": "relation", "sequence": "relation"}.get(found[1], found[1]), found[3]))
        return ADDITIVE
    found = match(r"create (unique )?index\b.*? on (?:only )?" + NAME + r" ?(.*)$")
    if found:
        # Índice sobre expressão executa funções nas linhas existentes; único pode recusar o código anterior.
        plain = re.fullmatch(r"(?:using [a-z]+ )?\([a-z_0-9, ]+\)", found[3])
        return ADDITIVE if ("relation", found[2]) in created or (plain and not found[1]) else FORWARD
    found = match(r"create (?:policy \S+|(?:constraint )?trigger \S+ .*?) on " + NAME)
    if found:
        return new("relation", found[1])
    found = match(r"alter table (?:if exists )?(?:only )?" + NAME + r" (.*)$")
    if found:
        if ("relation", found[1]) in created:
            # Partição e herança ligam a tabela nova a outra, possivelmente existente.
            return FORWARD if re.search(r"\b(attach|detach) partition\b|\binherit\b", found[2]) else ADDITIVE
        for action in split_actions(found[2]):
            if not re.match(COLUMN, action) or (
                    " not null" in action and not re.search(r" default (?!null)", action)):
                return FORWARD
        return ADDITIVE
    found = match(r"alter (function|type|sequence|view) " + NAME)
    if found:
        return new({"view": "relation", "sequence": "relation"}.get(found[1], found[1]), found[2])
    # Um único objeto e nada depois dos papéis; listas e `all … in schema` não casam.
    found = match(r"(grant|revoke) [a-z_0-9, ()]+? on (?:(table|function|schema|sequence|type) )?" + NAME
                  + r"(?: ?\([^()]*\))? (?:to|from) ([a-z_0-9, ]+)$")
    if found:
        kind = {"function": "function", "schema": "schema", "type": "type"}.get(found[2], "relation")
        if found[1] == "grant" and not {role.strip() for role in found[4].split(",")} <= APPLICATION:
            return FORWARD
        return new(kind, found[3])
    if match(INSERT):
        return ADDITIVE
    return FORWARD


def classify(files):
    """Devolve {nome do arquivo: (classe, primeiros comandos que a determinaram)} do lote pendente."""
    created, result = set(), {}
    for file in files:
        found = [(classify_statement(text, texts, created), text[:60])
                 for text, texts in statements(file.read_text())]
        worst = max((kind for kind, _ in found), key=ORDER.index, default=ADDITIVE)
        reasons = [text for kind, text in found if kind == worst and kind != ADDITIVE][:3]
        result[file.name] = (worst, reasons)
    return result

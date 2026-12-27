INDICATORS = (
    ("pratos_dia", "Satisfação com os pratos do dia (proteínas e guarnições)"),
    ("apresentacao", "Apresentação visual dos pratos"),
    ("temperatura", "Temperatura dos alimentos"),
    ("cheiro", "Cheiro das preparações"),
    ("sabor", "Sabor das preparações"),
    ("higiene_alimentos", "Higiene dos alimentos"),
    ("atendimento", "Atendimento da equipe"),
    ("higiene_utensilios", "Higiene de utensílios"),
)
# Códigos próprios: nomes parecidos entre os modelos não são o mesmo critério.
MODEL02_INDICATORS = (
    ("m02_variedade", "Variedade do cardápio"),
    ("m02_pontualidade", "Pontualidade no fornecimento de refeições"),
    ("m02_integridade", "Integridade nas embalagens/utensílios"),
    ("m02_apresentacao", "Apresentação visual"),
    ("m02_temperatura", "Temperatura"),
    ("m02_sabor_aroma", "Sabor e aroma"),
    ("m02_higiene_alimentos", "Higiene dos alimentos"),
    ("m02_apresentacao_equipe", "Apresentação da equipe"),
    ("m02_cordialidade", "Cordialidade da equipe"),
    ("m02_higiene_utensilios", "Higiene de utensílios e equipamentos"),
)
DEFAULT_MODEL = "modelo_01"
MODELS = {"modelo_01": INDICATORS, "modelo_02": MODEL02_INDICATORS}
OPTIONS = {
    "muito_satisfeito": "Muito satisfeito",
    "satisfeito": "Satisfeito",
    "razoavel": "Razoável",
    "insatisfeito": "Insatisfeito",
    "muito_insatisfeito": "Muito insatisfeito",
}
ANSWER_STATES = ("valid", "blank", "pending", "invalid", "excluded")

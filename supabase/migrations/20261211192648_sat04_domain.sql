begin;

-- Python str.split() reconhece este conjunto de espaços, inclusive U+001C–U+001F.
create function satisfaction.compact_spaces(p_text text) returns text
language sql immutable strict set search_path='' as $$
  select btrim(regexp_replace(p_text collate pg_catalog."C", U&'[\0009\000a\000b\000c\000d\001c\001d\001e\001f\0020\0085\00a0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200a\2028\2029\202f\205f\3000]+', ' ', 'g'));
$$;

-- PostgreSQL 17 usa Unicode anterior à versão 16. O caminho comum usa
-- normalize() nativo. O segundo contempla novas decomposições, classes de
-- combinação e pares de composição verificados contra unicodedata 16.0.
create function satisfaction.normalize_name(p_text text, p_compat boolean) returns text
language plpgsql immutable strict set search_path='' as $$
declare
  affected constant text := 'ࢗ𐗉𐗒𐗚𐗤𐵩𐵪𐵫𐵬𐵭𑎂𑎃𑎄𑎅𑎋𑎎𑎐𑎑𑎸𑎻𑏅𑏅𑎸𑏈𑏉𑏎𑏏𑏐𖄣𖄠𖄡𖄢𖄣𖄤𖄥𖄦𖄧𖄨𖄩𖄯𖵪𖵧𖵩𖵪𜳖𜳗𜳘𜳙𜳚𜳛𜳜𜳝𜳞𜳟𜳠𜳡𜳢𜳣𜳤𜳥𜳦𜳧𜳨𜳩𜳪𜳫𜳬𜳭𜳮𜳯𜳰𜳱𜳲𜳳𜳴𜳵𜳶𜳷𜳸𜳹𞗯𞗮';
  new_canonical constant jsonb := $ucd${"𐗉":"𐗉","𐗤":"𐗤","𑎃":"𑎃","𑎅":"𑎅","𑎎":"𑎎","𑎑":"𑎑","𑏅":"𑏅","𑏇":"𑏇","𑏈":"𑏈","𖄡":"𖄡","𖄢":"𖄢","𖄣":"𖄣","𖄤":"𖄤","𖄥":"𖄥","𖄦":"𖄦","𖄧":"𖄧","𖄨":"𖄨","𖵨":"𖵨","𖵩":"𖵩","𖵪":"𖵪"}$ucd$;
  new_compositions constant jsonb := $ucd${"𐗉":"𐗉","𐗤":"𐗤","𑎃":"𑎃","𑎅":"𑎅","𑎎":"𑎎","𑎑":"𑎑","𑏅":"𑏅","𑏇":"𑏇","𑏈":"𑏈","𖄡":"𖄡","𖄢":"𖄢","𖄣":"𖄣","𖄤":"𖄤","𖄥":"𖄥","𖄦":"𖄦","𖄧":"𖄧","𖄨":"𖄨","𖵨":"𖵨","𖵩":"𖵩","𖵪":"𖵪"}$ucd$;
  combining_classes constant jsonb := $ucd${
    "̀":230,"́":230,"̂":230,"̃":230,"̄":230,"̅":230,"̆":230,"̇":230,"̈":230,"̉":230,"̊":230,"̋":230,"̌":230,"̍":230,"̎":230,"̏":230,
    "̐":230,"̑":230,"̒":230,"̓":230,"̔":230,"̕":232,"̖":220,"̗":220,"̘":220,"̙":220,"̚":232,"̛":216,"̜":220,"̝":220,"̞":220,"̟":220,
    "̠":220,"̡":202,"̢":202,"̣":220,"̤":220,"̥":220,"̦":220,"̧":202,"̨":202,"̩":220,"̪":220,"̫":220,"̬":220,"̭":220,"̮":220,"̯":220,
    "̰":220,"̱":220,"̲":220,"̳":220,"̴":1,"̵":1,"̶":1,"̷":1,"̸":1,"̹":220,"̺":220,"̻":220,"̼":220,"̽":230,"̾":230,"̿":230,
    "̀":230,"́":230,"͂":230,"̓":230,"̈́":230,"ͅ":240,"͆":230,"͇":220,"͈":220,"͉":220,"͊":230,"͋":230,"͌":230,"͍":220,"͎":220,"͐":230,
    "͑":230,"͒":230,"͓":220,"͔":220,"͕":220,"͖":220,"͗":230,"͘":232,"͙":220,"͚":220,"͛":230,"͜":233,"͝":234,"͞":234,"͟":233,"͠":234,
    "͡":234,"͢":233,"ͣ":230,"ͤ":230,"ͥ":230,"ͦ":230,"ͧ":230,"ͨ":230,"ͩ":230,"ͪ":230,"ͫ":230,"ͬ":230,"ͭ":230,"ͮ":230,"ͯ":230,"҃":230,
    "҄":230,"҅":230,"҆":230,"҇":230,"֑":220,"֒":230,"֓":230,"֔":230,"֕":230,"֖":220,"֗":230,"֘":230,"֙":230,"֚":222,"֛":220,"֜":230,
    "֝":230,"֞":230,"֟":230,"֠":230,"֡":230,"֢":220,"֣":220,"֤":220,"֥":220,"֦":220,"֧":220,"֨":230,"֩":230,"֪":220,"֫":230,"֬":230,
    "֭":222,"֮":228,"֯":230,"ְ":10,"ֱ":11,"ֲ":12,"ֳ":13,"ִ":14,"ֵ":15,"ֶ":16,"ַ":17,"ָ":18,"ֹ":19,"ֺ":19,"ֻ":20,"ּ":21,
    "ֽ":22,"ֿ":23,"ׁ":24,"ׂ":25,"ׄ":230,"ׅ":220,"ׇ":18,"ؐ":230,"ؑ":230,"ؒ":230,"ؓ":230,"ؔ":230,"ؕ":230,"ؖ":230,"ؗ":230,"ؘ":30,
    "ؙ":31,"ؚ":32,"ً":27,"ٌ":28,"ٍ":29,"َ":30,"ُ":31,"ِ":32,"ّ":33,"ْ":34,"ٓ":230,"ٔ":230,"ٕ":220,"ٖ":220,"ٗ":230,"٘":230,
    "ٙ":230,"ٚ":230,"ٛ":230,"ٜ":220,"ٝ":230,"ٞ":230,"ٟ":220,"ٰ":35,"ۖ":230,"ۗ":230,"ۘ":230,"ۙ":230,"ۚ":230,"ۛ":230,"ۜ":230,"۟":230,
    "۠":230,"ۡ":230,"ۢ":230,"ۣ":220,"ۤ":230,"ۧ":230,"ۨ":230,"۪":220,"۫":230,"۬":230,"ۭ":220,"ܑ":36,"ܰ":230,"ܱ":220,"ܲ":230,"ܳ":230,
    "ܴ":220,"ܵ":230,"ܶ":230,"ܷ":220,"ܸ":220,"ܹ":220,"ܺ":230,"ܻ":220,"ܼ":220,"ܽ":230,"ܾ":220,"ܿ":230,"݀":230,"݁":230,"݂":220,"݃":230,
    "݄":220,"݅":230,"݆":220,"݇":230,"݈":220,"݉":230,"݊":230,"߫":230,"߬":230,"߭":230,"߮":230,"߯":230,"߰":230,"߱":230,"߲":220,"߳":230,
    "߽":220,"ࠖ":230,"ࠗ":230,"࠘":230,"࠙":230,"ࠛ":230,"ࠜ":230,"ࠝ":230,"ࠞ":230,"ࠟ":230,"ࠠ":230,"ࠡ":230,"ࠢ":230,"ࠣ":230,"ࠥ":230,"ࠦ":230,
    "ࠧ":230,"ࠩ":230,"ࠪ":230,"ࠫ":230,"ࠬ":230,"࠭":230,"࡙":220,"࡚":220,"࡛":220,"ࢗ":230,"࢘":230,"࢙":220,"࢚":220,"࢛":220,"࢜":230,"࢝":230,
    "࢞":230,"࢟":230,"࣊":230,"࣋":230,"࣌":230,"࣍":230,"࣎":230,"࣏":220,"࣐":220,"࣑":220,"࣒":220,"࣓":220,"ࣔ":230,"ࣕ":230,"ࣖ":230,"ࣗ":230,
    "ࣘ":230,"ࣙ":230,"ࣚ":230,"ࣛ":230,"ࣜ":230,"ࣝ":230,"ࣞ":230,"ࣟ":230,"࣠":230,"࣡":230,"ࣣ":220,"ࣤ":230,"ࣥ":230,"ࣦ":220,"ࣧ":230,"ࣨ":230,
    "ࣩ":220,"࣪":230,"࣫":230,"࣬":230,"࣭":220,"࣮":220,"࣯":220,"ࣰ":27,"ࣱ":28,"ࣲ":29,"ࣳ":230,"ࣴ":230,"ࣵ":230,"ࣶ":220,"ࣷ":230,"ࣸ":230,
    "ࣹ":220,"ࣺ":220,"ࣻ":230,"ࣼ":230,"ࣽ":230,"ࣾ":230,"ࣿ":230,"़":7,"्":9,"॑":230,"॒":220,"॓":230,"॔":230,"়":7,"্":9,"৾":230,
    "਼":7,"੍":9,"઼":7,"્":9,"଼":7,"୍":9,"்":9,"఼":7,"్":9,"ౕ":84,"ౖ":91,"಼":7,"್":9,"഻":9,"഼":9,"്":9,
    "්":9,"ุ":103,"ู":103,"ฺ":9,"่":107,"้":107,"๊":107,"๋":107,"ຸ":118,"ູ":118,"຺":9,"່":122,"້":122,"໊":122,"໋":122,"༘":220,
    "༙":220,"༵":220,"༷":220,"༹":216,"ཱ":129,"ི":130,"ུ":132,"ེ":130,"ཻ":130,"ོ":130,"ཽ":130,"ྀ":130,"ྂ":230,"ྃ":230,"྄":9,"྆":230,
    "྇":230,"࿆":220,"့":7,"္":9,"်":9,"ႍ":220,"፝":230,"፞":230,"፟":230,"᜔":9,"᜕":9,"᜴":9,"្":9,"៝":230,"ᢩ":228,"᤹":222,
    "᤺":230,"᤻":220,"ᨗ":230,"ᨘ":220,"᩠":9,"᩵":230,"᩶":230,"᩷":230,"᩸":230,"᩹":230,"᩺":230,"᩻":230,"᩼":230,"᩿":220,"᪰":230,"᪱":230,
    "᪲":230,"᪳":230,"᪴":230,"᪵":220,"᪶":220,"᪷":220,"᪸":220,"᪹":220,"᪺":220,"᪻":230,"᪼":230,"᪽":220,"ᪿ":220,"ᫀ":220,"᫁":230,"᫂":230,
    "᫃":220,"᫄":220,"᫅":230,"᫆":230,"᫇":230,"᫈":230,"᫉":230,"᫊":220,"᫋":230,"ᫌ":230,"ᫍ":230,"ᫎ":230,"᬴":7,"᭄":9,"᭫":230,"᭬":220,
    "᭭":230,"᭮":230,"᭯":230,"᭰":230,"᭱":230,"᭲":230,"᭳":230,"᮪":9,"᮫":9,"᯦":7,"᯲":9,"᯳":9,"᰷":7,"᳐":230,"᳑":230,"᳒":230,
    "᳔":1,"᳕":220,"᳖":220,"᳗":220,"᳘":220,"᳙":220,"᳚":230,"᳛":230,"᳜":220,"᳝":220,"᳞":220,"᳟":220,"᳠":230,"᳢":1,"᳣":1,"᳤":1,
    "᳥":1,"᳦":1,"᳧":1,"᳨":1,"᳭":220,"᳴":230,"᳸":230,"᳹":230,"᷀":230,"᷁":230,"᷂":220,"᷃":230,"᷄":230,"᷅":230,"᷆":230,"᷇":230,
    "᷈":230,"᷉":230,"᷊":220,"᷋":230,"᷌":230,"᷍":234,"᷎":214,"᷏":220,"᷐":202,"᷑":230,"᷒":230,"ᷓ":230,"ᷔ":230,"ᷕ":230,"ᷖ":230,"ᷗ":230,
    "ᷘ":230,"ᷙ":230,"ᷚ":230,"ᷛ":230,"ᷜ":230,"ᷝ":230,"ᷞ":230,"ᷟ":230,"ᷠ":230,"ᷡ":230,"ᷢ":230,"ᷣ":230,"ᷤ":230,"ᷥ":230,"ᷦ":230,"ᷧ":230,
    "ᷨ":230,"ᷩ":230,"ᷪ":230,"ᷫ":230,"ᷬ":230,"ᷭ":230,"ᷮ":230,"ᷯ":230,"ᷰ":230,"ᷱ":230,"ᷲ":230,"ᷳ":230,"ᷴ":230,"᷵":230,"᷶":232,"᷷":228,
    "᷸":228,"᷹":220,"᷺":218,"᷻":230,"᷼":233,"᷽":220,"᷾":230,"᷿":220,"⃐":230,"⃑":230,"⃒":1,"⃓":1,"⃔":230,"⃕":230,"⃖":230,"⃗":230,
    "⃘":1,"⃙":1,"⃚":1,"⃛":230,"⃜":230,"⃡":230,"⃥":1,"⃦":1,"⃧":230,"⃨":220,"⃩":230,"⃪":1,"⃫":1,"⃬":220,"⃭":220,"⃮":220,
    "⃯":220,"⃰":230,"⳯":230,"⳰":230,"⳱":230,"⵿":9,"ⷠ":230,"ⷡ":230,"ⷢ":230,"ⷣ":230,"ⷤ":230,"ⷥ":230,"ⷦ":230,"ⷧ":230,"ⷨ":230,"ⷩ":230,
    "ⷪ":230,"ⷫ":230,"ⷬ":230,"ⷭ":230,"ⷮ":230,"ⷯ":230,"ⷰ":230,"ⷱ":230,"ⷲ":230,"ⷳ":230,"ⷴ":230,"ⷵ":230,"ⷶ":230,"ⷷ":230,"ⷸ":230,"ⷹ":230,
    "ⷺ":230,"ⷻ":230,"ⷼ":230,"ⷽ":230,"ⷾ":230,"ⷿ":230,"〪":218,"〫":228,"〬":232,"〭":222,"〮":224,"〯":224,"゙":8,"゚":8,"꙯":230,"ꙴ":230,
    "ꙵ":230,"ꙶ":230,"ꙷ":230,"ꙸ":230,"ꙹ":230,"ꙺ":230,"ꙻ":230,"꙼":230,"꙽":230,"ꚞ":230,"ꚟ":230,"꛰":230,"꛱":230,"꠆":9,"꠬":9,"꣄":9,
    "꣠":230,"꣡":230,"꣢":230,"꣣":230,"꣤":230,"꣥":230,"꣦":230,"꣧":230,"꣨":230,"꣩":230,"꣪":230,"꣫":230,"꣬":230,"꣭":230,"꣮":230,"꣯":230,
    "꣰":230,"꣱":230,"꤫":220,"꤬":220,"꤭":220,"꥓":9,"꦳":7,"꧀":9,"ꪰ":230,"ꪲ":230,"ꪳ":230,"ꪴ":220,"ꪷ":230,"ꪸ":230,"ꪾ":230,"꪿":230,
    "꫁":230,"꫶":9,"꯭":9,"ﬞ":26,"︠":230,"︡":230,"︢":230,"︣":230,"︤":230,"︥":230,"︦":230,"︧":220,"︨":220,"︩":220,"︪":220,"︫":220,
    "︬":220,"︭":220,"︮":230,"︯":230,"𐇽":220,"𐋠":220,"𐍶":230,"𐍷":230,"𐍸":230,"𐍹":230,"𐍺":230,"𐨍":220,"𐨏":230,"𐨸":230,"𐨹":1,"𐨺":220,
    "𐨿":9,"𐫥":230,"𐫦":220,"𐴤":230,"𐴥":230,"𐴦":230,"𐴧":230,"𐵩":230,"𐵪":230,"𐵫":230,"𐵬":230,"𐵭":230,"𐺫":230,"𐺬":230,"𐻽":220,"𐻾":220,
    "𐻿":220,"𐽆":220,"𐽇":220,"𐽈":230,"𐽉":230,"𐽊":230,"𐽋":220,"𐽌":230,"𐽍":220,"𐽎":220,"𐽏":220,"𐽐":220,"𐾂":230,"𐾃":220,"𐾄":230,"𐾅":220,
    "𑁆":9,"𑁰":9,"𑁿":9,"𑂹":9,"𑂺":7,"𑄀":230,"𑄁":230,"𑄂":230,"𑄳":9,"𑄴":9,"𑅳":7,"𑇀":9,"𑇊":7,"𑈵":9,"𑈶":7,"𑋩":7,
    "𑋪":9,"𑌻":7,"𑌼":7,"𑍍":9,"𑍦":230,"𑍧":230,"𑍨":230,"𑍩":230,"𑍪":230,"𑍫":230,"𑍬":230,"𑍰":230,"𑍱":230,"𑍲":230,"𑍳":230,"𑍴":230,
    "𑏎":9,"𑏏":9,"𑏐":9,"𑑂":9,"𑑆":7,"𑑞":230,"𑓂":9,"𑓃":7,"𑖿":9,"𑗀":7,"𑘿":9,"𑚶":9,"𑚷":7,"𑜫":9,"𑠹":9,"𑠺":7,
    "𑤽":9,"𑤾":9,"𑥃":7,"𑧠":9,"𑨴":9,"𑩇":9,"𑪙":9,"𑰿":9,"𑵂":7,"𑵄":9,"𑵅":9,"𑶗":9,"𑽁":9,"𑽂":9,"𖄯":9,"𖫰":1,
    "𖫱":1,"𖫲":1,"𖫳":1,"𖫴":1,"𖬰":230,"𖬱":230,"𖬲":230,"𖬳":230,"𖬴":230,"𖬵":230,"𖬶":230,"𖿰":6,"𖿱":6,"𛲞":1,"𝅥":216,"𝅦":216,
    "𝅧":1,"𝅨":1,"𝅩":1,"𝅭":226,"𝅮":216,"𝅯":216,"𝅰":216,"𝅱":216,"𝅲":216,"𝅻":220,"𝅼":220,"𝅽":220,"𝅾":220,"𝅿":220,"𝆀":220,"𝆁":220,
    "𝆂":220,"𝆅":230,"𝆆":230,"𝆇":230,"𝆈":230,"𝆉":230,"𝆊":220,"𝆋":220,"𝆪":230,"𝆫":230,"𝆬":230,"𝆭":230,"𝉂":230,"𝉃":230,"𝉄":230,"𞀀":230,
    "𞀁":230,"𞀂":230,"𞀃":230,"𞀄":230,"𞀅":230,"𞀆":230,"𞀈":230,"𞀉":230,"𞀊":230,"𞀋":230,"𞀌":230,"𞀍":230,"𞀎":230,"𞀏":230,"𞀐":230,"𞀑":230,
    "𞀒":230,"𞀓":230,"𞀔":230,"𞀕":230,"𞀖":230,"𞀗":230,"𞀘":230,"𞀛":230,"𞀜":230,"𞀝":230,"𞀞":230,"𞀟":230,"𞀠":230,"𞀡":230,"𞀣":230,"𞀤":230,
    "𞀦":230,"𞀧":230,"𞀨":230,"𞀩":230,"𞀪":230,"𞂏":230,"𞄰":230,"𞄱":230,"𞄲":230,"𞄳":230,"𞄴":230,"𞄵":230,"𞄶":230,"𞊮":230,"𞋬":230,"𞋭":230,
    "𞋮":230,"𞋯":230,"𞓬":232,"𞓭":232,"𞓮":220,"𞓯":230,"𞗮":230,"𞗯":220,"𞣐":220,"𞣑":220,"𞣒":220,"𞣓":220,"𞣔":220,"𞣕":220,"𞣖":220,"𞥄":230,
    "𞥅":230,"𞥆":230,"𞥇":230,"𞥈":230,"𞥉":230,"𞥊":7
  }$ucd$;
  decomposed text;
  item record;
  output text[] := '{}';
  starter integer := 0;
  previous_class integer := 0;
  candidate text;
begin
  if translate(p_text, affected, '') = p_text then
    return pg_catalog.normalize(p_text, case when p_compat then 'NFKC' else 'NFC' end);
  end if;
  if p_compat then
    p_text := translate(p_text, '𜳖𜳗𜳘𜳙𜳚𜳛𜳜𜳝𜳞𜳟𜳠𜳡𜳢𜳣𜳤𜳥𜳦𜳧𜳨𜳩𜳪𜳫𜳬𜳭𜳮𜳯𜳰𜳱𜳲𜳳𜳴𜳵𜳶𜳷𜳸𜳹', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  end if;
  select string_agg(coalesce(new_canonical ->> ch, ch), '' order by pos) into decomposed
  from regexp_split_to_table(p_text, '') with ordinality as chars(ch, pos);
  decomposed := pg_catalog.normalize(decomposed, case when p_compat then 'NFKD' else 'NFD' end);

  for item in
    with marks as (
      select ch, pos, coalesce((combining_classes ->> ch)::integer, 0) as cclass
      from regexp_split_to_table(decomposed, '') with ordinality as chars(ch, pos)
    ), segments as (
      select *, count(*) filter (where cclass = 0) over (order by pos) as segment
      from marks
    )
    select ch, cclass from segments order by segment, cclass, pos
  loop
    if starter > 0 and (previous_class = 0 or previous_class < item.cclass) then
      candidate := coalesce(new_compositions ->> (output[starter] || item.ch),
        pg_catalog.normalize(output[starter] || item.ch, 'NFC'));
      if length(candidate) = 1 then
        output[starter] := candidate;
        continue;
      end if;
    end if;
    output := array_append(output, item.ch);
    if item.cclass = 0 then starter := cardinality(output); end if;
    previous_class := item.cclass;
  end loop;
  return array_to_string(output, '');
end;
$$;

-- Mapa completo de casefold do Python 3.14 (Unicode 16.0.0).
-- normalize() usa as tabelas Unicode do servidor. A collation C compara a chave por bytes.
create function satisfaction.research_name_key(p_name text) returns text
language sql immutable strict set search_path='' as $$
  select coalesce(string_agg(
    coalesce($fold${"ß":"ss","İ":"i̇","ŉ":"ʼn","ǰ":"ǰ","ΐ":"ΐ","ΰ":"ΰ","և":"եւ","ẖ":"ẖ","ẗ":"ẗ","ẘ":"ẘ","ẙ":"ẙ","ẚ":"aʾ","ẞ":"ss","ὐ":"ὐ","ὒ":"ὒ","ὔ":"ὔ","ὖ":"ὖ","ᾀ":"ἀι","ᾁ":"ἁι","ᾂ":"ἂι","ᾃ":"ἃι","ᾄ":"ἄι","ᾅ":"ἅι","ᾆ":"ἆι","ᾇ":"ἇι","ᾈ":"ἀι","ᾉ":"ἁι","ᾊ":"ἂι","ᾋ":"ἃι","ᾌ":"ἄι","ᾍ":"ἅι","ᾎ":"ἆι","ᾏ":"ἇι","ᾐ":"ἠι","ᾑ":"ἡι","ᾒ":"ἢι","ᾓ":"ἣι","ᾔ":"ἤι","ᾕ":"ἥι","ᾖ":"ἦι","ᾗ":"ἧι","ᾘ":"ἠι","ᾙ":"ἡι","ᾚ":"ἢι","ᾛ":"ἣι","ᾜ":"ἤι","ᾝ":"ἥι","ᾞ":"ἦι","ᾟ":"ἧι","ᾠ":"ὠι","ᾡ":"ὡι","ᾢ":"ὢι","ᾣ":"ὣι","ᾤ":"ὤι","ᾥ":"ὥι","ᾦ":"ὦι","ᾧ":"ὧι","ᾨ":"ὠι","ᾩ":"ὡι","ᾪ":"ὢι","ᾫ":"ὣι","ᾬ":"ὤι","ᾭ":"ὥι","ᾮ":"ὦι","ᾯ":"ὧι","ᾲ":"ὰι","ᾳ":"αι","ᾴ":"άι","ᾶ":"ᾶ","ᾷ":"ᾶι","ᾼ":"αι","ῂ":"ὴι","ῃ":"ηι","ῄ":"ήι","ῆ":"ῆ","ῇ":"ῆι","ῌ":"ηι","ῒ":"ῒ","ΐ":"ΐ","ῖ":"ῖ","ῗ":"ῗ","ῢ":"ῢ","ΰ":"ΰ","ῤ":"ῤ","ῦ":"ῦ","ῧ":"ῧ","ῲ":"ὼι","ῳ":"ωι","ῴ":"ώι","ῶ":"ῶ","ῷ":"ῶι","ῼ":"ωι","ﬀ":"ff","ﬁ":"fi","ﬂ":"fl","ﬃ":"ffi","ﬄ":"ffl","ﬅ":"st","ﬆ":"st","ﬓ":"մն","ﬔ":"մե","ﬕ":"մի","ﬖ":"վն","ﬗ":"մխ"}$fold$::jsonb ->> ch,
      translate(ch, $src$ABCDEFGHIJKLMNOPQRSTUVWXYZµÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝÞĀĂĄĆĈĊČĎĐĒĔĖĘĚĜĞĠĢĤĦĨĪĬĮĲĴĶĹĻĽĿŁŃŅŇŊŌŎŐŒŔŖŘŚŜŞŠŢŤŦŨŪŬŮŰŲŴŶŸŹŻŽſƁƂƄƆƇƉƊƋƎƏƐƑƓƔƖƗƘƜƝƟƠƢƤƦƧƩƬƮƯƱƲƳƵƷƸƼǄǅǇǈǊǋǍǏǑǓǕǗǙǛǞǠǢǤǦǨǪǬǮǱǲǴǶǷǸǺǼǾȀȂȄȆȈȊȌȎȐȒȔȖȘȚȜȞȠȢȤȦȨȪȬȮȰȲȺȻȽȾɁɃɄɅɆɈɊɌɎͅͰͲͶͿΆΈΉΊΌΎΏΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩΪΫςϏϐϑϕϖϘϚϜϞϠϢϤϦϨϪϬϮϰϱϴϵϷϹϺϽϾϿЀЁЂЃЄЅІЇЈЉЊЋЌЍЎЏАБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯѠѢѤѦѨѪѬѮѰѲѴѶѸѺѼѾҀҊҌҎҐҒҔҖҘҚҜҞҠҢҤҦҨҪҬҮҰҲҴҶҸҺҼҾӀӁӃӅӇӉӋӍӐӒӔӖӘӚӜӞӠӢӤӦӨӪӬӮӰӲӴӶӸӺӼӾԀԂԄԆԈԊԌԎԐԒԔԖԘԚԜԞԠԢԤԦԨԪԬԮԱԲԳԴԵԶԷԸԹԺԻԼԽԾԿՀՁՂՃՄՅՆՇՈՉՊՋՌՍՎՏՐՑՒՓՔՕՖႠႡႢႣႤႥႦႧႨႩႪႫႬႭႮႯႰႱႲႳႴႵႶႷႸႹႺႻႼႽႾႿჀჁჂჃჄჅჇჍᏸᏹᏺᏻᏼᏽᲀᲁᲂᲃᲄᲅᲆᲇᲈᲉᲐᲑᲒᲓᲔᲕᲖᲗᲘᲙᲚᲛᲜᲝᲞᲟᲠᲡᲢᲣᲤᲥᲦᲧᲨᲩᲪᲫᲬᲭᲮᲯᲰᲱᲲᲳᲴᲵᲶᲷᲸᲹᲺᲽᲾᲿḀḂḄḆḈḊḌḎḐḒḔḖḘḚḜḞḠḢḤḦḨḪḬḮḰḲḴḶḸḺḼḾṀṂṄṆṈṊṌṎṐṒṔṖṘṚṜṞṠṢṤṦṨṪṬṮṰṲṴṶṸṺṼṾẀẂẄẆẈẊẌẎẐẒẔẛẠẢẤẦẨẪẬẮẰẲẴẶẸẺẼẾỀỂỄỆỈỊỌỎỐỒỔỖỘỚỜỞỠỢỤỦỨỪỬỮỰỲỴỶỸỺỼỾἈἉἊἋἌἍἎἏἘἙἚἛἜἝἨἩἪἫἬἭἮἯἸἹἺἻἼἽἾἿὈὉὊὋὌὍὙὛὝὟὨὩὪὫὬὭὮὯᾸᾹᾺΆιῈΈῊΉῘῙῚΊῨῩῪΎῬῸΌῺΏΩKÅℲⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫⅬⅭⅮⅯↃⒶⒷⒸⒹⒺⒻⒼⒽⒾⒿⓀⓁⓂⓃⓄⓅⓆⓇⓈⓉⓊⓋⓌⓍⓎⓏⰀⰁⰂⰃⰄⰅⰆⰇⰈⰉⰊⰋⰌⰍⰎⰏⰐⰑⰒⰓⰔⰕⰖⰗⰘⰙⰚⰛⰜⰝⰞⰟⰠⰡⰢⰣⰤⰥⰦⰧⰨⰩⰪⰫⰬⰭⰮⰯⱠⱢⱣⱤⱧⱩⱫⱭⱮⱯⱰⱲⱵⱾⱿⲀⲂⲄⲆⲈⲊⲌⲎⲐⲒⲔⲖⲘⲚⲜⲞⲠⲢⲤⲦⲨⲪⲬⲮⲰⲲⲴⲶⲸⲺⲼⲾⳀⳂⳄⳆⳈⳊⳌⳎⳐⳒⳔⳖⳘⳚⳜⳞⳠⳢⳫⳭⳲꙀꙂꙄꙆꙈꙊꙌꙎꙐꙒꙔꙖꙘꙚꙜꙞꙠꙢꙤꙦꙨꙪꙬꚀꚂꚄꚆꚈꚊꚌꚎꚐꚒꚔꚖꚘꚚꜢꜤꜦꜨꜪꜬꜮꜲꜴꜶꜸꜺꜼꜾꝀꝂꝄꝆꝈꝊꝌꝎꝐꝒꝔꝖꝘꝚꝜꝞꝠꝢꝤꝦꝨꝪꝬꝮꝹꝻꝽꝾꞀꞂꞄꞆꞋꞍꞐꞒꞖꞘꞚꞜꞞꞠꞢꞤꞦꞨꞪꞫꞬꞭꞮꞰꞱꞲꞳꞴꞶꞸꞺꞼꞾꟀꟂꟄꟅꟆꟇꟉꟋꟌꟐꟖꟘꟚꟜꟵꭰꭱꭲꭳꭴꭵꭶꭷꭸꭹꭺꭻꭼꭽꭾꭿꮀꮁꮂꮃꮄꮅꮆꮇꮈꮉꮊꮋꮌꮍꮎꮏꮐꮑꮒꮓꮔꮕꮖꮗꮘꮙꮚꮛꮜꮝꮞꮟꮠꮡꮢꮣꮤꮥꮦꮧꮨꮩꮪꮫꮬꮭꮮꮯꮰꮱꮲꮳꮴꮵꮶꮷꮸꮹꮺꮻꮼꮽꮾꮿＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺ𐐀𐐁𐐂𐐃𐐄𐐅𐐆𐐇𐐈𐐉𐐊𐐋𐐌𐐍𐐎𐐏𐐐𐐑𐐒𐐓𐐔𐐕𐐖𐐗𐐘𐐙𐐚𐐛𐐜𐐝𐐞𐐟𐐠𐐡𐐢𐐣𐐤𐐥𐐦𐐧𐒰𐒱𐒲𐒳𐒴𐒵𐒶𐒷𐒸𐒹𐒺𐒻𐒼𐒽𐒾𐒿𐓀𐓁𐓂𐓃𐓄𐓅𐓆𐓇𐓈𐓉𐓊𐓋𐓌𐓍𐓎𐓏𐓐𐓑𐓒𐓓𐕰𐕱𐕲𐕳𐕴𐕵𐕶𐕷𐕸𐕹𐕺𐕼𐕽𐕾𐕿𐖀𐖁𐖂𐖃𐖄𐖅𐖆𐖇𐖈𐖉𐖊𐖌𐖍𐖎𐖏𐖐𐖑𐖒𐖔𐖕𐲀𐲁𐲂𐲃𐲄𐲅𐲆𐲇𐲈𐲉𐲊𐲋𐲌𐲍𐲎𐲏𐲐𐲑𐲒𐲓𐲔𐲕𐲖𐲗𐲘𐲙𐲚𐲛𐲜𐲝𐲞𐲟𐲠𐲡𐲢𐲣𐲤𐲥𐲦𐲧𐲨𐲩𐲪𐲫𐲬𐲭𐲮𐲯𐲰𐲱𐲲𐵐𐵑𐵒𐵓𐵔𐵕𐵖𐵗𐵘𐵙𐵚𐵛𐵜𐵝𐵞𐵟𐵠𐵡𐵢𐵣𐵤𐵥𑢠𑢡𑢢𑢣𑢤𑢥𑢦𑢧𑢨𑢩𑢪𑢫𑢬𑢭𑢮𑢯𑢰𑢱𑢲𑢳𑢴𑢵𑢶𑢷𑢸𑢹𑢺𑢻𑢼𑢽𑢾𑢿𖹀𖹁𖹂𖹃𖹄𖹅𖹆𖹇𖹈𖹉𖹊𖹋𖹌𖹍𖹎𖹏𖹐𖹑𖹒𖹓𖹔𖹕𖹖𖹗𖹘𖹙𖹚𖹛𖹜𖹝𖹞𖹟𞤀𞤁𞤂𞤃𞤄𞤅𞤆𞤇𞤈𞤉𞤊𞤋𞤌𞤍𞤎𞤏𞤐𞤑𞤒𞤓𞤔𞤕𞤖𞤗𞤘𞤙𞤚𞤛𞤜𞤝𞤞𞤟𞤠𞤡$src$, $dst$abcdefghijklmnopqrstuvwxyzμàáâãäåæçèéêëìíîïðñòóôõöøùúûüýþāăąćĉċčďđēĕėęěĝğġģĥħĩīĭįĳĵķĺļľŀłńņňŋōŏőœŕŗřśŝşšţťŧũūŭůűųŵŷÿźżžsɓƃƅɔƈɖɗƌǝəɛƒɠɣɩɨƙɯɲɵơƣƥʀƨʃƭʈưʊʋƴƶʒƹƽǆǆǉǉǌǌǎǐǒǔǖǘǚǜǟǡǣǥǧǩǫǭǯǳǳǵƕƿǹǻǽǿȁȃȅȇȉȋȍȏȑȓȕȗșțȝȟƞȣȥȧȩȫȭȯȱȳⱥȼƚⱦɂƀʉʌɇɉɋɍɏιͱͳͷϳάέήίόύώαβγδεζηθικλμνξοπρστυφχψωϊϋσϗβθφπϙϛϝϟϡϣϥϧϩϫϭϯκρθεϸϲϻͻͼͽѐёђѓєѕіїјљњћќѝўџабвгдежзийклмнопрстуфхцчшщъыьэюяѡѣѥѧѩѫѭѯѱѳѵѷѹѻѽѿҁҋҍҏґғҕҗҙқҝҟҡңҥҧҩҫҭүұҳҵҷҹһҽҿӏӂӄӆӈӊӌӎӑӓӕӗәӛӝӟӡӣӥӧөӫӭӯӱӳӵӷӹӻӽӿԁԃԅԇԉԋԍԏԑԓԕԗԙԛԝԟԡԣԥԧԩԫԭԯաբգդեզէըթժիլխծկհձղճմյնշոչպջռսվտրցւփքօֆⴀⴁⴂⴃⴄⴅⴆⴇⴈⴉⴊⴋⴌⴍⴎⴏⴐⴑⴒⴓⴔⴕⴖⴗⴘⴙⴚⴛⴜⴝⴞⴟⴠⴡⴢⴣⴤⴥⴧⴭᏰᏱᏲᏳᏴᏵвдосттъѣꙋᲊაბგდევზთიკლმნოპჟრსტუფქღყშჩცძწჭხჯჰჱჲჳჴჵჶჷჸჹჺჽჾჿḁḃḅḇḉḋḍḏḑḓḕḗḙḛḝḟḡḣḥḧḩḫḭḯḱḳḵḷḹḻḽḿṁṃṅṇṉṋṍṏṑṓṕṗṙṛṝṟṡṣṥṧṩṫṭṯṱṳṵṷṹṻṽṿẁẃẅẇẉẋẍẏẑẓẕṡạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹỻỽỿἀἁἂἃἄἅἆἇἐἑἒἓἔἕἠἡἢἣἤἥἦἧἰἱἲἳἴἵἶἷὀὁὂὃὄὅὑὓὕὗὠὡὢὣὤὥὦὧᾰᾱὰάιὲέὴήῐῑὶίῠῡὺύῥὸόὼώωkåⅎⅰⅱⅲⅳⅴⅵⅶⅷⅸⅹⅺⅻⅼⅽⅾⅿↄⓐⓑⓒⓓⓔⓕⓖⓗⓘⓙⓚⓛⓜⓝⓞⓟⓠⓡⓢⓣⓤⓥⓦⓧⓨⓩⰰⰱⰲⰳⰴⰵⰶⰷⰸⰹⰺⰻⰼⰽⰾⰿⱀⱁⱂⱃⱄⱅⱆⱇⱈⱉⱊⱋⱌⱍⱎⱏⱐⱑⱒⱓⱔⱕⱖⱗⱘⱙⱚⱛⱜⱝⱞⱟⱡɫᵽɽⱨⱪⱬɑɱɐɒⱳⱶȿɀⲁⲃⲅⲇⲉⲋⲍⲏⲑⲓⲕⲗⲙⲛⲝⲟⲡⲣⲥⲧⲩⲫⲭⲯⲱⲳⲵⲷⲹⲻⲽⲿⳁⳃⳅⳇⳉⳋⳍⳏⳑⳓⳕⳗⳙⳛⳝⳟⳡⳣⳬⳮⳳꙁꙃꙅꙇꙉꙋꙍꙏꙑꙓꙕꙗꙙꙛꙝꙟꙡꙣꙥꙧꙩꙫꙭꚁꚃꚅꚇꚉꚋꚍꚏꚑꚓꚕꚗꚙꚛꜣꜥꜧꜩꜫꜭꜯꜳꜵꜷꜹꜻꜽꜿꝁꝃꝅꝇꝉꝋꝍꝏꝑꝓꝕꝗꝙꝛꝝꝟꝡꝣꝥꝧꝩꝫꝭꝯꝺꝼᵹꝿꞁꞃꞅꞇꞌɥꞑꞓꞗꞙꞛꞝꞟꞡꞣꞥꞧꞩɦɜɡɬɪʞʇʝꭓꞵꞷꞹꞻꞽꞿꟁꟃꞔʂᶎꟈꟊɤꟍꟑꟗꟙꟛƛꟶᎠᎡᎢᎣᎤᎥᎦᎧᎨᎩᎪᎫᎬᎭᎮᎯᎰᎱᎲᎳᎴᎵᎶᎷᎸᎹᎺᎻᎼᎽᎾᎿᏀᏁᏂᏃᏄᏅᏆᏇᏈᏉᏊᏋᏌᏍᏎᏏᏐᏑᏒᏓᏔᏕᏖᏗᏘᏙᏚᏛᏜᏝᏞᏟᏠᏡᏢᏣᏤᏥᏦᏧᏨᏩᏪᏫᏬᏭᏮᏯａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚ𐐨𐐩𐐪𐐫𐐬𐐭𐐮𐐯𐐰𐐱𐐲𐐳𐐴𐐵𐐶𐐷𐐸𐐹𐐺𐐻𐐼𐐽𐐾𐐿𐑀𐑁𐑂𐑃𐑄𐑅𐑆𐑇𐑈𐑉𐑊𐑋𐑌𐑍𐑎𐑏𐓘𐓙𐓚𐓛𐓜𐓝𐓞𐓟𐓠𐓡𐓢𐓣𐓤𐓥𐓦𐓧𐓨𐓩𐓪𐓫𐓬𐓭𐓮𐓯𐓰𐓱𐓲𐓳𐓴𐓵𐓶𐓷𐓸𐓹𐓺𐓻𐖗𐖘𐖙𐖚𐖛𐖜𐖝𐖞𐖟𐖠𐖡𐖣𐖤𐖥𐖦𐖧𐖨𐖩𐖪𐖫𐖬𐖭𐖮𐖯𐖰𐖱𐖳𐖴𐖵𐖶𐖷𐖸𐖹𐖻𐖼𐳀𐳁𐳂𐳃𐳄𐳅𐳆𐳇𐳈𐳉𐳊𐳋𐳌𐳍𐳎𐳏𐳐𐳑𐳒𐳓𐳔𐳕𐳖𐳗𐳘𐳙𐳚𐳛𐳜𐳝𐳞𐳟𐳠𐳡𐳢𐳣𐳤𐳥𐳦𐳧𐳨𐳩𐳪𐳫𐳬𐳭𐳮𐳯𐳰𐳱𐳲𐵰𐵱𐵲𐵳𐵴𐵵𐵶𐵷𐵸𐵹𐵺𐵻𐵼𐵽𐵾𐵿𐶀𐶁𐶂𐶃𐶄𐶅𑣀𑣁𑣂𑣃𑣄𑣅𑣆𑣇𑣈𑣉𑣊𑣋𑣌𑣍𑣎𑣏𑣐𑣑𑣒𑣓𑣔𑣕𑣖𑣗𑣘𑣙𑣚𑣛𑣜𑣝𑣞𑣟𖹠𖹡𖹢𖹣𖹤𖹥𖹦𖹧𖹨𖹩𖹪𖹫𖹬𖹭𖹮𖹯𖹰𖹱𖹲𖹳𖹴𖹵𖹶𖹷𖹸𖹹𖹺𖹻𖹼𖹽𖹾𖹿𞤢𞤣𞤤𞤥𞤦𞤧𞤨𞤩𞤪𞤫𞤬𞤭𞤮𞤯𞤰𞤱𞤲𞤳𞤴𞤵𞤶𞤷𞤸𞤹𞤺𞤻𞤼𞤽𞤾𞤿𞥀𞥁𞥂𞥃$dst$)),
    '' order by pos
  ), '')
  from regexp_split_to_table(
    satisfaction.compact_spaces(satisfaction.normalize_name(p_name, true)), ''
  ) with ordinality as chars(ch, pos);
$$;

create type satisfaction.vote_option as enum (
  'muito_satisfeito', 'satisfeito', 'razoavel', 'insatisfeito', 'muito_insatisfeito'
);
create type satisfaction.answer_state as enum ('valid', 'blank', 'pending', 'invalid', 'excluded');
create type satisfaction.batch_status as enum ('queued', 'processing', 'completed', 'failed');
create type satisfaction.page_status as enum ('queued', 'recognized', 'geometry', 'failed');

create table satisfaction.researches (
  id uuid primary key default gen_random_uuid(),
  unit_id uuid not null references core.units(id),
  name text not null check (length(name) between 1 and 120 and name =
    satisfaction.normalize_name(satisfaction.compact_spaces(name), false)),
  name_key text collate pg_catalog."C" generated always as (satisfaction.research_name_key(name)) stored,
  competence date not null check (isfinite(competence) and extract(day from competence) = 1),
  version bigint not null default 1 check (version > 0),
  last_batch_number bigint not null default 0 check (last_batch_number >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  unique (unit_id, name_key)
);
create index sat04_researches_competence on satisfaction.researches (competence, unit_id);

create table satisfaction.batches (
  id uuid primary key default gen_random_uuid(),
  research_id uuid not null references satisfaction.researches(id),
  number bigint not null check (number > 0),
  name text check (length(name) between 1 and 120),
  status satisfaction.batch_status not null default 'queued',
  expected_sheets integer check (expected_sheets > 0),
  is_empty boolean not null default false,
  version bigint not null default 1 check (version > 0),
  received_at timestamptz not null default clock_timestamp(),
  created_at timestamptz not null default clock_timestamp(),
  finalized_at timestamptz,
  check (finalized_at is null or (status = 'completed' and not is_empty)),
  unique (research_id, number),
  unique (research_id, id)
);

create table satisfaction.documents (
  id uuid primary key default gen_random_uuid(),
  research_id uuid not null,
  batch_id uuid not null,
  foreign key (research_id, batch_id) references satisfaction.batches(research_id, id),
  original_name text not null check (length(original_name) between 1 and 255),
  received_at timestamptz not null default clock_timestamp(),
  byte_size bigint check (byte_size > 0),
  custody_state text not null default 'unavailable'
    check (custody_state in ('online', 'archiving', 'archived', 'restoring', 'unavailable')),
  object_key text unique,
  check (custody_state <> 'online' or object_key is not null),
  unique (research_id, batch_id, id)
);
create index sat04_documents_batch on satisfaction.documents (batch_id);

create table satisfaction.document_fingerprints (
  sha256 bytea primary key check (octet_length(sha256) = 32),
  document_id uuid not null unique references satisfaction.documents(id),
  reserved_at timestamptz not null default clock_timestamp()
);

create table satisfaction.pages (
  research_id uuid not null,
  batch_id uuid not null,
  document_id uuid not null,
  page_number integer not null check (page_number > 0),
  foreign key (research_id, batch_id, document_id)
    references satisfaction.documents(research_id, batch_id, id),
  status satisfaction.page_status not null default 'queued',
  disposition text check (disposition in ('reference', 'disregarded')),
  recovery_state text check (recovery_state in ('pending', 'recovered', 'rescan')),
  recovery_version bigint not null default 0 check (recovery_version >= 0),
  comment_possible boolean not null default false,
  reason_code text,
  raster_sha256 bytea check (octet_length(raster_sha256) = 32),
  primary key (document_id, page_number),
  unique (research_id, batch_id, document_id, page_number)
);
create index sat04_pages_batch on satisfaction.pages (batch_id);
create index sat04_pages_raster on satisfaction.pages (raster_sha256) where raster_sha256 is not null;

create table satisfaction.forms (
  id uuid primary key default gen_random_uuid(),
  research_id uuid not null references satisfaction.researches(id),
  batch_id uuid,
  document_id uuid,
  page_number integer,
  foreign key (research_id, batch_id, document_id, page_number)
    references satisfaction.pages(research_id, batch_id, document_id, page_number),
  check (num_nonnulls(batch_id, document_id, page_number) in (0, 3)),
  unique (document_id, page_number),
  unique (id, research_id),
  unique (id, document_id, page_number),
  created_at timestamptz not null default clock_timestamp()
);
create index sat04_forms_scope on satisfaction.forms (research_id, batch_id);

create table satisfaction.indicators (
  code text primary key,
  ordinal smallint not null unique check (ordinal between 1 and 8)
);
insert into satisfaction.indicators (code, ordinal) values
  ('pratos_dia', 1), ('apresentacao', 2), ('temperatura', 3), ('cheiro', 4),
  ('sabor', 5), ('higiene_alimentos', 6), ('atendimento', 7), ('higiene_utensilios', 8);

create table satisfaction.answers (
  form_id uuid not null,
  research_id uuid not null,
  indicator text not null references satisfaction.indicators(code),
  state satisfaction.answer_state not null,
  final_option satisfaction.vote_option,
  version bigint not null default 1 check (version > 0),
  check ((state = 'valid') = (final_option is not null)),
  primary key (form_id, indicator),
  unique (form_id, indicator, research_id),
  foreign key (form_id, research_id) references satisfaction.forms(id, research_id)
);

create table satisfaction.page_attempts (
  document_id uuid not null,
  page_number integer not null,
  attempt integer not null check (attempt > 0),
  status satisfaction.page_status not null,
  algorithm_version text not null check (algorithm_version <> ''),
  reason_code text,
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object'),
  processed_at timestamptz not null default clock_timestamp(),
  primary key (document_id, page_number, attempt),
  foreign key (document_id, page_number) references satisfaction.pages(document_id, page_number)
);

create table satisfaction.answer_readings (
  form_id uuid not null,
  indicator text not null,
  document_id uuid not null,
  page_number integer not null,
  attempt integer not null,
  automatic_state satisfaction.answer_state not null,
  automatic_option satisfaction.vote_option,
  suggested_option satisfaction.vote_option,
  confirmed_marks satisfaction.vote_option[] not null default '{}'
    check (cardinality(confirmed_marks) <= 5 and array_position(confirmed_marks, null) is null),
  rule text check (rule = 'best_marked_option_v1'),
  reason_code text,
  evidence jsonb not null default '{}' check (jsonb_typeof(evidence) = 'object'),
  check ((automatic_state = 'valid') = (automatic_option is not null)),
  primary key (form_id, indicator, attempt),
  foreign key (form_id, indicator) references satisfaction.answers(form_id, indicator),
  foreign key (form_id, document_id, page_number)
    references satisfaction.forms(id, document_id, page_number),
  foreign key (document_id, page_number, attempt)
    references satisfaction.page_attempts(document_id, page_number, attempt)
);
create index sat04_readings_attempt on satisfaction.answer_readings (document_id, page_number, attempt);

create table satisfaction.answer_revisions (
  form_id uuid not null,
  research_id uuid not null,
  indicator text not null,
  version bigint not null check (version > 1),
  previous_state satisfaction.answer_state not null,
  previous_option satisfaction.vote_option,
  state satisfaction.answer_state not null,
  final_option satisfaction.vote_option,
  justification text check (length(justification) between 1 and 500),
  actor_id uuid not null default auth.uid() references core.profiles(id),
  decided_at timestamptz not null default clock_timestamp(),
  check ((previous_state = 'valid') = (previous_option is not null)),
  check ((state = 'valid') = (final_option is not null)),
  primary key (form_id, indicator, version),
  foreign key (form_id, indicator, research_id)
    references satisfaction.answers(form_id, indicator, research_id)
);

create table satisfaction.page_decisions (
  document_id uuid not null,
  page_number integer not null,
  version bigint not null check (version > 0),
  request_id uuid not null,
  action text not null check (action in ('save', 'undo', 'pending', 'rescan', 'reference', 'disregard', 'restore')),
  justification text check (length(justification) between 1 and 500),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id uuid not null default auth.uid() references core.profiles(id),
  decided_at timestamptz not null default clock_timestamp(),
  check (action not in ('undo', 'rescan', 'reference', 'disregard', 'restore') or justification is not null),
  primary key (document_id, page_number, version),
  unique (document_id, page_number, request_id),
  foreign key (document_id, page_number) references satisfaction.pages(document_id, page_number)
);

create table satisfaction.comment_revisions (
  form_id uuid not null,
  research_id uuid not null,
  version bigint not null check (version > 0),
  state text not null check (state in ('pending', 'transcribed', 'dismissed', 'removed')),
  body text check (length(body) between 1 and 8000),
  detected boolean not null,
  actor_id uuid not null default auth.uid() references core.profiles(id),
  decided_at timestamptz not null default clock_timestamp(),
  check ((state = 'transcribed') = (body is not null)),
  check (state not in ('pending', 'dismissed') or detected),
  primary key (form_id, version),
  foreign key (form_id, research_id) references satisfaction.forms(id, research_id)
);

create table satisfaction.research_events (
  id uuid primary key default gen_random_uuid(),
  research_id uuid not null references satisfaction.researches(id),
  batch_id uuid,
  action text not null check (action in ('create', 'edit', 'close', 'reopen', 'finalize')),
  version bigint not null check (version > 0),
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  actor_id uuid not null default auth.uid() references core.profiles(id),
  occurred_at timestamptz not null default clock_timestamp(),
  check ((action = 'finalize') = (batch_id is not null)),
  foreign key (research_id, batch_id) references satisfaction.batches(research_id, id)
);
create index sat04_events_research on satisfaction.research_events (research_id, occurred_at, id);
create index sat04_events_batch on satisfaction.research_events (batch_id) where batch_id is not null;

-- A verificação diferida também protege escritores internos e cargas futuras.
create function satisfaction.check_form_answers() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  ids uuid[];
  form uuid;
begin
  if tg_table_name = 'forms' then
    ids := array[new.id];
  elsif tg_op = 'DELETE' then
    ids := array[old.form_id];
  elsif tg_op = 'UPDATE' then
    ids := array[old.form_id, new.form_id];
  else
    ids := array[new.form_id];
  end if;
  foreach form in array ids loop
    if exists (select from satisfaction.forms where id = form) and
       (select count(*) from satisfaction.answers where form_id = form) <> 8 then
      raise exception 'O formulário exige oito indicadores' using errcode='23514';
    end if;
  end loop;
  return null;
end;
$$;

create constraint trigger sat04_form_complete after insert or update of id on satisfaction.forms
  deferrable initially deferred for each row execute function satisfaction.check_form_answers();
create constraint trigger sat04_answers_complete after insert or delete or update of form_id on satisfaction.answers
  deferrable initially deferred for each row execute function satisfaction.check_form_answers();

-- Locks de entrada mantêm a atividade da unidade estável até o commit.
-- A função de trigger tem acesso limitado pelo código a um lock de leitura no Core.
create function satisfaction.check_new_entry() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  target_unit uuid;
  closed timestamptz;
begin
  if tg_table_name = 'researches' then
    target_unit := new.unit_id;
  else
    select r.unit_id, r.closed_at into strict target_unit, closed
    from satisfaction.researches r where r.id = new.research_id for update;
    if closed is not null then
      raise exception 'Pesquisa concluída' using errcode='PT409';
    end if;
  end if;
  perform 1 from core.units where id = target_unit and active for share;
  if not found then
    raise exception 'Unidade indisponível para novas entradas' using errcode='PT409';
  end if;
  -- O ACL de INSERT é avaliado pelo invocador. Revalidar também neste novo comando
  -- evita usar um snapshot anterior à espera pelo lock da unidade.
  if auth.uid() is not null and tg_table_name <> 'batches' and (
    not private.identity_enabled() or not private.has_unit_permission(
      case when tg_table_name = 'researches' then 'satisfaction.research.manage' else 'satisfaction.form.create' end,
      target_unit
    ) or not private.has_unit_permission('satisfaction.research.read', target_unit)
  ) then
    raise exception 'Operação indisponível no escopo' using errcode='42501';
  end if;
  if tg_table_name = 'batches' then
    update satisfaction.researches r set last_batch_number = r.last_batch_number + 1
    where r.id = new.research_id returning r.last_batch_number into new.number;
  end if;
  return new;
end;
$$;

create trigger sat04_new_research before insert on satisfaction.researches
  for each row execute function satisfaction.check_new_entry();
create trigger sat04_new_batch before insert on satisfaction.batches
  for each row execute function satisfaction.check_new_entry();
create trigger sat04_manual_entry before insert on satisfaction.forms
  for each row when (new.batch_id is null) execute function satisfaction.check_new_entry();

-- Todos os acessos às relações privadas são concedidos explicitamente na migration de RPCs.
do $$
declare relation text;
begin
  foreach relation in array array[
    'researches', 'batches', 'documents', 'document_fingerprints', 'pages', 'forms', 'indicators',
    'answers', 'page_attempts', 'answer_readings', 'answer_revisions', 'page_decisions',
    'comment_revisions', 'research_events'
  ] loop
    execute format('alter table satisfaction.%I enable row level security', relation);
    execute format('revoke all on table satisfaction.%I from public, anon, authenticated', relation);
    if to_regrole('service_role') is not null then
      execute format('revoke all on table satisfaction.%I from service_role', relation);
    end if;
  end loop;
end;
$$;

revoke all on function satisfaction.check_form_answers(), satisfaction.check_new_entry(),
  satisfaction.compact_spaces(text), satisfaction.normalize_name(text, boolean),
  satisfaction.research_name_key(text) from public, anon, authenticated;

commit;

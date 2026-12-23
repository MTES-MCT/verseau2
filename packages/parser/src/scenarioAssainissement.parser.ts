import * as sax from 'sax';
import { SandreScenarioCode, SandreScenarioVersion, SandreTags } from './sandreConstants';
import {
  AgglomerationAssainissement,
  Analyse,
  Destination,
  Emetteur,
  EvenOuvrageAssainissement,
  FctAssainissement,
  OuvrageDepollution,
  PointMesure,
  Prelevement,
  Scenario,
  SystemeCollecte,
  ValeurCaracteristiqueRejet,
} from './scenarioAssainissement';

export class XmlParseBudgetError extends Error {
  readonly code = 'XML_PARSE_BUDGET_EXCEEDED';
}

// A 70 MiB sample of annual data contains 1,509,442 elements and 69,234 analyses.
const MAX_ELEMENTS = 2_500_000;
const MAX_ANALYSES = 150_000;
const MAX_DEPTH = 64;
const MAX_TEXT_LENGTH = 25 * 1024 * 1024;
const MAX_START_TAG_LENGTH = 16_384;

export async function parseScenarioAssainissementXml(
  xmlInput: string | AsyncIterable<string>,
): Promise<FctAssainissement> {
  let elements = 0;
  let analyses = 0;
  let textLength = 0;
  let readingStartTag = false;
  function checkStartTag() {
    if (readingStartTag && parser.position - parser.startTagPosition + 1 > MAX_START_TAG_LENGTH) {
      throw new XmlParseBudgetError('XML opening tag too long');
    }
  }
  function countText(text: string) {
    textLength += text.length;
    if (textLength > MAX_TEXT_LENGTH) {
      throw new XmlParseBudgetError('Too much XML text');
    }
  }
  const parser = sax.parser(true, {
    trim: true,
    normalize: true,
    xmlns: true,
  });

  const result: FctAssainissement = {
    scenario: {} as Scenario,
    ouvrages: [],
    systemesCollecte: [],
  };

  let stack: any[] = [];
  // Root context
  let root: any = {};
  stack.push(root);

  parser.onopentagstart = () => {
    readingStartTag = true;
    if (++elements > MAX_ELEMENTS || stack.length > MAX_DEPTH) {
      throw new XmlParseBudgetError('XML element count or depth exceeded');
    }
  };
  parser.oncdata = countText;
  parser.onopentag = (node: sax.QualifiedTag) => {
    checkStartTag();
    readingStartTag = false;
    const tagName = node.local;
    if (tagName === SandreTags.Analyse && ++analyses > MAX_ANALYSES) {
      throw new XmlParseBudgetError('Too many XML analyses');
    }
    const newObj: any = {};

    const parent = stack[stack.length - 1];

    if (Array.isArray(parent)) {
      parent.push(newObj);
    } else {
      if (parent[tagName]) {
        if (!Array.isArray(parent[tagName])) {
          parent[tagName] = [parent[tagName]];
        }
        parent[tagName].push(newObj);
      } else {
        parent[tagName] = newObj;
      }
    }

    Object.defineProperty(newObj, '_name', {
      value: tagName,
      enumerable: false,
    });

    stack.push(newObj);
  };

  parser.ontext = (text) => {
    countText(text);
    const current = stack[stack.length - 1];
    if (current) {
      if (!current._text) current._text = '';
      current._text += text;
    }
  };

  parser.onclosetag = (tagName) => {
    const current = stack.pop();
    const name = current._name;

    // Simplify object if it only has text
    let finalValue = current;
    const keys = Object.keys(current);
    if (current._text && (keys.length === 0 || (keys.length === 1 && keys[0] === '_text'))) {
      finalValue = current._text;
    }

    // Update the parent reference to this new simplified value
    const parent = stack[stack.length - 1];

    if (finalValue !== current) {
      // We need to swap it in the parent
      if (Array.isArray(parent[name])) {
        const arr = parent[name];
        arr[arr.length - 1] = finalValue;
      } else {
        parent[name] = finalValue;
      }
    }

    // Check if this was one of our target objects
    if (name === SandreTags.Scenario) {
      result.scenario = mapScenario(finalValue);
      delete parent[name];
    } else if (name === SandreTags.OuvrageDepollution) {
      result.ouvrages.push(mapOuvrage(finalValue));
      if (Array.isArray(parent[name])) {
        const arr = parent[name];
        arr.pop();
      } else {
        delete parent[name];
      }
    } else if (name === SandreTags.SystemeCollecte) {
      result.systemesCollecte.push(mapSystemeCollecte(finalValue));
      if (Array.isArray(parent[name])) {
        const arr = parent[name];
        arr.pop();
      } else {
        delete parent[name];
      }
    }
  };

  parser.onerror = (err) => {
    throw err;
  };

  // sax checks token buffer lengths between writes, including for string inputs.
  const write = (chunk: string) => {
    const size = 4096;
    for (let offset = 0; offset < chunk.length; offset += size) {
      parser.write(chunk.slice(offset, offset + size));
      checkStartTag();
    }
  };
  if (typeof xmlInput === 'string') {
    write(xmlInput);
  } else {
    for await (const chunk of xmlInput) {
      write(chunk);
    }
  }
  parser.close();
  return result;
}

interface ContactXmlElement {
  name: string;
  prefix: string;
  uri: string;
  start: number;
  openEnd: number;
  closeStart: number;
  selfClosing: boolean;
  indent?: string;
  childIndent?: string;
}

/** Only whitespace at the start of a tag's line counts as indentation. */
function xmlIndentAt(xml: string, position: number): string | undefined {
  let start = position;
  while (start > 0 && (xml[start - 1] === ' ' || xml[start - 1] === '\t')) {
    start--;
  }
  if (start === 0 || xml[start - 1] === '\n' || xml[start - 1] === '\r') {
    return xml.slice(start, position);
  }
  return undefined;
}

function insertXmlBlockBefore(xml: string, position: number, block: string, lineEnding: string): string {
  const insertionPoint = position - (xmlIndentAt(xml, position)?.length ?? 0);
  const previous = xml[insertionPoint - 1];
  const separator = insertionPoint === 0 || previous === '\n' || previous === '\r' ? '' : lineEnding;
  return xml.slice(0, insertionPoint) + separator + block + lineEnding + xml.slice(insertionPoint);
}

function insertXmlChild(
  xml: string,
  parent: ContactXmlElement,
  block: string,
  lineEnding: string,
  prepend = false,
): string {
  if (parent.selfClosing) {
    // Expand only the empty element; retain its original attributes and quoting.
    return (
      xml.slice(0, parent.openEnd - 2) +
      `>${lineEnding}${block}${lineEnding}${parent.indent ?? ''}</${parent.name}>` +
      xml.slice(parent.openEnd)
    );
  }
  if (prepend) {
    const next = xml[parent.openEnd];
    const separator = next === '\n' || next === '\r' ? '' : lineEnding;
    return xml.slice(0, parent.openEnd) + lineEnding + block + separator + xml.slice(parent.openEnd);
  }
  return insertXmlBlockBefore(xml, parent.closeStart, block, lineEnding);
}

function escapeXmlText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Add a missing sender name without changing an existing value. */
export function addNameTagToXml(xml: string, nomContact: string): string {
  return updateContactXml(xml, { NomContact: nomContact }, false);
}

/** Impose the referential contact, including an empty email when it is unavailable. */
export function setContactInXml(xml: string, contact: { nomContact: string; melContact: string | null }): string {
  return updateContactXml(xml, { NomContact: contact.nomContact, MelContact: contact.melContact ?? '' }, true);
}

/**
 * Locate elements with strict SAX, then insert into the original source rather than
 * reserialize it. Only requested contact values and missing elements change.
 * Parsing stops at the first Scenario's close; errors encountered before
 * that point throw, while the remaining source is retained without validation.
 */
function updateContactXml(
  xml: string,
  values: Partial<Record<'NomContact' | 'MelContact', string>>,
  overwrite: boolean,
): string {
  const parser = sax.parser(true, { xmlns: true, position: true });
  const scenarioComplete = new Error('Scenario parsing complete');
  const stack: ContactXmlElement[] = [];
  let scenario: ContactXmlElement | undefined;
  let emetteur: ContactXmlElement | undefined;
  let contact: ContactXmlElement | undefined;
  let destinataire: ContactXmlElement | undefined;
  const existingTags = new Set<string>();
  const replacements: Array<{ element: ContactXmlElement; value: string }> = [];
  let indentationUnit: string | undefined;

  parser.onopentag = (tag: sax.QualifiedTag) => {
    const parent = stack[stack.length - 1];
    const element: ContactXmlElement = {
      name: tag.name,
      prefix: tag.prefix,
      uri: tag.uri,
      // sax offsets are UTF-16 string positions; startTagPosition is one-based.
      start: parser.startTagPosition - 1,
      openEnd: parser.position,
      closeStart: parser.position,
      selfClosing: tag.isSelfClosing,
      indent: xmlIndentAt(xml, parser.startTagPosition - 1),
    };
    if (
      parent?.indent !== undefined &&
      element.indent !== undefined &&
      element.indent.length > parent.indent.length &&
      element.indent.startsWith(parent.indent)
    ) {
      parent.childIndent ??= element.indent;
      indentationUnit ??= element.indent.slice(parent.indent.length);
    }
    if (tag.local === 'Scenario' && !scenario) {
      scenario = element;
    } else if (tag.local === 'Emetteur' && !emetteur && (!parent || (parent === scenario && tag.uri === parent.uri))) {
      emetteur = element;
    } else if (tag.local === 'Destinataire' && !destinataire && parent === scenario && tag.uri === parent?.uri) {
      destinataire = element;
    } else if (tag.local === 'Contact' && !contact && parent === emetteur && tag.uri === parent?.uri) {
      contact = element;
    } else if (
      (tag.local === 'NomContact' || tag.local === 'MelContact') &&
      parent === contact &&
      tag.uri === parent?.uri
    ) {
      const value = values[tag.local];
      if (value !== undefined) {
        existingTags.add(tag.local);
        if (overwrite) {
          replacements.push({ element, value });
        }
      }
    }
    stack.push(element);
  };
  parser.onclosetag = () => {
    const element = stack.pop();
    if (element && !element.selfClosing) {
      element.closeStart = parser.startTagPosition - 1;
    }
    if (element && element === scenario) {
      // sax has no stop method; unwind write immediately, even inside a large chunk.
      throw scenarioComplete;
    }
  };
  parser.onerror = (error) => {
    throw error;
  };
  try {
    parser.write(xml).close();
  } catch (error) {
    // Only the intentional stop is caught. Real SAX errors must still propagate.
    if (error !== scenarioComplete) {
      throw error;
    }
  }

  const parent = contact ?? emetteur ?? scenario;
  if (!parent) {
    return xml;
  }
  const missingValues = Object.entries(values).filter(([tag]) => !existingTags.has(tag));
  let result = xml;
  if (missingValues.length > 0) {
    const lineEnding = xml.includes('\r\n') ? '\r\n' : '\n';
    const unit =
      parent.childIndent?.slice(parent.indent?.length ?? 0) ??
      indentationUnit ??
      (parent.indent?.includes('\t') ? '\t' : '  ');
    let indent = parent.childIndent ?? (parent.indent ?? '') + unit;
    if (!emetteur && destinataire) {
      indent = destinataire.indent ?? indent;
    }
    const prefix = parent.prefix ? `${parent.prefix}:` : '';
    const tags: string[] = [];
    if (!contact) {
      tags.push('Contact');
    }
    if (!emetteur) {
      tags.unshift('Emetteur');
    }
    const lines = tags.map((tag, depth) => {
      const leading = indent + unit.repeat(depth);
      return `${leading}<${prefix}${tag}>`;
    });
    for (const [tag, value] of missingValues) {
      lines.push(`${indent}${unit.repeat(tags.length)}<${prefix}${tag}>${escapeXmlText(value)}</${prefix}${tag}>`);
    }
    for (let depth = tags.length - 1; depth >= 0; depth--) {
      lines.push(`${indent}${unit.repeat(depth)}</${prefix}${tags[depth]}>`);
    }
    const block = lines.join(lineEnding);
    if (!emetteur && destinataire) {
      result = insertXmlBlockBefore(xml, destinataire.start, block, lineEnding);
    } else {
      result = insertXmlChild(xml, parent, block, lineEnding, !emetteur);
    }
  }

  // Missing values were appended after existing contact elements, so their original
  // offsets are still valid. Apply all replacements in one pass, without copying
  // the entire XML once per element (duplicate tags may occur in untrusted input).
  const parts: string[] = [];
  let cursor = 0;
  for (const { element, value } of replacements) {
    const start = element.selfClosing ? element.openEnd - 2 : element.openEnd;
    const end = element.selfClosing ? element.openEnd : element.closeStart;
    const text = escapeXmlText(value);
    parts.push(result.slice(cursor, start), element.selfClosing ? `>${text}</${element.name}>` : text);
    cursor = end;
  }
  if (parts.length === 0) {
    return result;
  }
  parts.push(result.slice(cursor));
  return parts.join('');
}

export function checkScenarioCodeAndVersion(scenario: Scenario): boolean {
  return (
    scenario.codeScenario === SandreScenarioCode.FCT_ASSAIN &&
    (scenario.versionScenario === SandreScenarioVersion.V4 || scenario.versionScenario === SandreScenarioVersion.V3)
  );
}

function mapScenario(raw: any): Scenario {
  return {
    codeScenario: raw[SandreTags.CodeScenario],
    versionScenario: raw[SandreTags.VersionScenario],
    emetteur: mapEmetteur(raw[SandreTags.Emetteur]),
    dateDebutReference: raw[SandreTags.DateDebutReference],
    dateFinReference: raw[SandreTags.DateFinReference],
  };
}

function mapEmetteur(raw: any): Emetteur {
  return {
    cdIntervenant: raw[SandreTags.CdIntervenant],
    nomIntervenant: raw[SandreTags.NomIntervenant],
  };
}

function mapOuvrage(raw: any): OuvrageDepollution {
  return {
    cdOuvrageDepollution: raw[SandreTags.CdOuvrageDepollution],
    typeOuvrageDepollution: raw[SandreTags.TypeOuvrageDepollution],
    // Unused by controleV1 and controleMetierV2 services - commented out to reduce object size
    // nomOuvrageDepollution: raw[SandreTags.NomOuvrageDepollution],
    natureSystTraitementEauxUsees: raw[SandreTags.NatureSystTraitementEauxUsees],
    pointMesure: mapPointMesureList(raw[SandreTags.PointMesure]),
    evenOuvragesAssainissement: mapEvenOuvrageAssainissementList(raw[SandreTags.EvenOuvrageAssainissement]),
    valeurCaracteristiqueRejets: mapValeurCaracteristiqueRejetList(raw[SandreTags.ValeurCaracteristiqueRejet]),
  };
}

function mapValeurCaracteristiqueRejetList(raw: any): ValeurCaracteristiqueRejet[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(mapValeurCaracteristiqueRejet);
}

function mapValeurCaracteristiqueRejet(raw: any): ValeurCaracteristiqueRejet {
  return {
    destination: mapDestination(raw[SandreTags.Destination]),
    periodeCalcul: raw[SandreTags.PeriodeCalcul],
  };
}

function mapDestination(raw: any): Destination {
  return {
    cdOuvrageAval: raw[SandreTags.CdOuvrageAval],
    typeOuvrageAval: raw[SandreTags.TypeOuvrageAval],
  };
}

function mapSystemeCollecte(raw: any): SystemeCollecte {
  return {
    cdSystemeCollecte: raw[SandreTags.CdSystemeCollecte],
    // Unused by controleV1 and controleMetierV2 services - commented out to reduce object size
    // lbSystemeCollecte: raw[SandreTags.LbSystemeCollecte],
    pointMesure: mapPointMesureList(raw[SandreTags.PointMesure]),
    agglomerationAssainissement: mapAgglomerationAssainissement(raw[SandreTags.AgglomerationAssainissement]),
    // Unused by controleV1 and controleMetierV2 services - commented out to reduce object size
    // evenOuvragesAssainissement: mapEvenOuvrageAssainissementList(raw[SandreTags.EvenOuvrageAssainissement]),
    // valeurCaracteristiqueRejets: mapValeurCaracteristiqueRejetList(raw[SandreTags.ValeurCaracteristiqueRejet]),
  };
}

function mapAgglomerationAssainissement(raw: any): AgglomerationAssainissement | undefined {
  if (!raw) {
    return undefined;
  }
  return {
    cdAgglomerationAssainissement: raw[SandreTags.CdAgglomerationAssainissement],
  };
}

function mapPointMesureList(raw: any): PointMesure[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(mapPointMesure);
}

function mapPointMesure(raw: any): PointMesure {
  return {
    numeroPointMesure: raw[SandreTags.NumeroPointMesure],
    // Unused by controleV1 and controleMetierV2 services - commented out to reduce object size
    // typeAppareilMesure: raw[SandreTags.TypeAppareilMesure],
    locGlobalePointMesure: raw[SandreTags.LocGlobalePointMesure],
    prelevement: mapPrelevementList(raw[SandreTags.Prlvt]),
  };
}

function mapPrelevementList(raw: any): Prelevement[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(mapPrelevement);
}

function mapPrelevement(raw: any): Prelevement {
  return {
    cdSupport: raw[SandreTags.Support]?.[SandreTags.CdSupport],
    datePrlvt: raw[SandreTags.DatePrlvt],
    conformitePrlvt: raw[SandreTags.ConformitePrlvt],
    analyse: mapAnalyseList(raw[SandreTags.Analyse]),
    accrePrlvt: raw[SandreTags.AccrePrlvt],
  };
}

function mapAnalyseList(raw: any): Analyse[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(mapAnalyse);
}

function mapAnalyse(raw: any): Analyse {
  return {
    rsAnalyse: raw[SandreTags.RsAnalyse],
    lqAna: raw[SandreTags.LQAna],
    accreAna: raw[SandreTags.AccreAna],
    inSituAnalyse: raw[SandreTags.InSituAnalyse],
    statutRsAnalyse: raw[SandreTags.StatutRsAnalyse],
    qualRsAnalyse: raw[SandreTags.QualRsAnalyse],
    cdFractionAnalysee: raw[SandreTags.FractionAnalysee]?.[SandreTags.CdFractionAnalysee],
    cdMethode: raw[SandreTags.MethodeAna]?.[SandreTags.CdMethode],
    cdParametre: raw[SandreTags.Parametre]?.[SandreTags.CdParametre],
    cdUniteMesure: raw[SandreTags.UniteMesure]?.[SandreTags.CdUniteMesure],
    finalite: raw[SandreTags.FinaliteAnalyse],
    cdRemAnalyse: raw[SandreTags.CdRemAnalyse],
  };
}

function mapEvenOuvrageAssainissementList(raw: any): EvenOuvrageAssainissement[] {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map(mapEvenOuvrageAssainissement);
}

function mapEvenOuvrageAssainissement(raw: any): EvenOuvrageAssainissement {
  return {
    typeEvenOuvrageAssainissement: raw[SandreTags.TypeEvenOuvrageAssainissement],
  };
}

import type { Link, PhrasingContent, Root, RootContent } from 'mdast';

type Node = Root | RootContent;

export class KoreanMarkdown {
  public static readonly plugin =
    () =>
    (tree: Root, file: { toString: () => string }): Root =>
      KoreanMarkdown.fixTree(tree, file.toString());

  private static fixTree<T extends Node>(node: T, source: string): T {
    if (!('children' in node)) {
      return node;
    }
    const children = node.children.flatMap((child) => {
      const fixedChild = KoreanMarkdown.fixTree(child, source);
      return KoreanMarkdown.fix(fixedChild, source);
    });
    return Object.assign({}, node, { children });
  }

  private static fix(node: RootContent, source: string): RootContent[] {
    if (node.type === 'emphasis' || node.type === 'strong') {
      const start = node.position?.start.offset ?? 0;
      const isMaskedText = /[\p{L}\p{N}-][*_]*$/u.test(source.slice(0, start));
      const marker = source.charAt(start).repeat(node.type === 'strong' ? 2 : 1);
      return isMaskedText ? [KoreanMarkdown.text(marker), ...node.children, KoreanMarkdown.text(marker)] : [node];
    }
    return node.type === 'link' ? KoreanMarkdown.splitParticle(node, source) : [node];
  }

  private static splitParticle(link: Link, source: string): PhrasingContent[] {
    const label = link.children.at(0);
    const wasWrittenAsLink = /[[<]/.test(source.charAt(link.position?.start.offset ?? source.length));
    if (wasWrittenAsLink || label?.type !== 'text' || !link.url.endsWith(label.value)) {
      return [link];
    }
    const address = label.value.replace(/[([{"']*\p{Script=Hangul}.*$/u, '');
    const particle = label.value.slice(address.length);
    if (particle === '') {
      return [link];
    }
    const url = link.url.slice(0, link.url.length - particle.length);
    return [{ ...link, url, children: [KoreanMarkdown.text(address)] }, KoreanMarkdown.text(particle)];
  }

  private static text(value: string): PhrasingContent {
    return { type: 'text', value };
  }
}

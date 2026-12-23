import { describe, expect, it } from '@jest/globals';
import './short-markdown';
import { ShortMarkdown } from './short-markdown';

const render = (content: string): DocumentFragment => {
  const element = document.createElement('short-markdown') as ShortMarkdown;
  element.content = content;
  return element.document;
};

describe('markdown', () => {
  it('strips scripts and event handlers', () => {
    const fragment = render('hi <img src="x" onerror="alert(1)"> <script>alert(1)</script>');
    expect(fragment.querySelector('script')).toBeNull();
    expect(fragment.querySelector('img')?.hasAttribute('onerror')).toBe(false);
  });

  it('keeps links, heading ids and md-filled-button', () => {
    const fragment = render(
      '## Title\n\n[a](https://example.com) <md-filled-button>Go</md-filled-button>',
    );
    expect(fragment.querySelector('h2')?.id).toBe('title');
    expect(fragment.querySelector('a')?.getAttribute('target')).toBe('_blank');
    expect(fragment.querySelector('md-filled-button')?.textContent).toBe('Go');
  });
});

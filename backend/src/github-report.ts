import { Document, ExternalHyperlink, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import PDFDocument from 'pdfkit';
import type { GitHubSummary } from './github-eod';

const title = 'HUMORA — Daily Leadership Brief';
const cutoffFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true
});

function reportSections(summary: GitHubSummary) {
  const { commits, cutoff, repository, pull_requests, brief, status } = summary;
  const metadata = `${repository} · ${cutoffFormat.format(cutoff)} IST · ${commits.length} commits · ${pull_requests.length} merged PRs · ${brief?.follow_ups ?? '—'} follow-ups`;
  const views = brief ? [
    { heading: 'Organization Head View', bullets: brief.organization_head },
    { heading: 'Admin View', bullets: brief.admin }
  ] : [];
  const message = {
    generated: '',
    pending: 'Summary pending.',
    no_activity: 'No GitHub activity in this reporting window.',
    legacy: commits.length ? 'Archived commit snapshot.' : 'No commits in this reporting window.'
  }[status];
  const sources = [
    ...pull_requests.map(pr => ({ label: `PR #${pr.number} · ${pr.title}`, url: `https://github.com/${repository}/pull/${pr.number}` })),
    ...commits.map(commit => ({
      label: `${commit.sha.slice(0, 7)} · ${commit.subject} · ${commit.author} · ${commit.timestamp}`,
      url: `https://github.com/${repository}/commit/${commit.sha}`
    }))
  ];
  return { metadata, views, message, sources };
}

export function renderGitHubReport(summaries: GitHubSummary[]) {
  const children = [new Paragraph({ text: title, heading: HeadingLevel.TITLE })];
  for (const summary of summaries) {
    const { metadata, views, message, sources } = reportSections(summary);
    children.push(new Paragraph({ text: summary.reporting_day, heading: HeadingLevel.HEADING_1 }), new Paragraph(metadata));
    if (message) children.push(new Paragraph(message));
    for (const view of views) {
      children.push(new Paragraph({ text: view.heading, heading: HeadingLevel.HEADING_2 }));
      children.push(...view.bullets.map(text => new Paragraph({ text, bullet: { level: 0 } })));
    }
    if (sources.length) children.push(new Paragraph({ text: 'GitHub references', heading: HeadingLevel.HEADING_2 }));
    for (const source of sources) {
      children.push(new Paragraph({
        bullet: { level: 0 },
        children: [new ExternalHyperlink({
          link: source.url,
          children: [new TextRun({ text: source.label, style: 'Hyperlink' })]
        })]
      }));
    }
  }
  return Packer.toBuffer(new Document({ sections: [{ children }] }));
}

export function renderGitHubPdf(summaries: GitHubSummary[]) {
  return new Promise<Buffer>((resolve, reject) => {
    const pdf = new PDFDocument({ margin: 48, info: { Title: title } });
    const chunks: Buffer[] = [];
    pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
    pdf.fontSize(21).text(title).moveDown();
    for (const summary of summaries) {
      const { metadata, views, message, sources } = reportSections(summary);
      pdf.fontSize(15).text(summary.reporting_day);
      pdf.fontSize(10).text(metadata).moveDown();
      if (message) pdf.text(message).moveDown();
      for (const view of views) {
        pdf.fontSize(13).text(view.heading);
        pdf.fontSize(11).list(view.bullets).moveDown();
      }
      if (sources.length) pdf.fontSize(13).text('GitHub references');
      for (const source of sources) {
        pdf.fontSize(10).fillColor('#184e94').text(source.label, { link: source.url, underline: true });
      }
      pdf.fillColor('#000000').moveDown();
    }
    pdf.end();
  });
}

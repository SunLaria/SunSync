import React, { useEffect } from 'react';
import ReactDOM from 'react-dom/client';
import { invoke } from '@tauri-apps/api/core';
import { DocumentBody, diagramsPending } from './DocumentBody';
import './print.css';

interface PrintJob {
  markdown: string;
  title: string;
  rtl: boolean;
}

const PrintDocument: React.FC<{ job: PrintJob }> = ({ job }) => {
  useEffect(() => {
    // Timers only: a hidden window does not get animation frames
    const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));
    void (async () => {
      await sleep(150);
      for (let i = 0; i < 200 && diagramsPending(); i += 1) await sleep(100);
      await document.fonts.ready;
      await Promise.all(Array.from(document.images, (img) => img.decode().catch(() => {})));
      await sleep(150);
      await invoke('print_job_ready', {
        error: null,
        contentHeight: document.documentElement.scrollHeight,
      });
    })().catch((e) => invoke('print_job_ready', { error: String(e) }));
  }, []);

  return (
    <div className="doc-page">
      <DocumentBody markdown={job.markdown} />
    </div>
  );
};

invoke<PrintJob | null>('get_print_job')
  .then((job) => {
    if (!job) return invoke('print_job_ready', { error: 'No document to print' });
    document.title = job.title;
    document.documentElement.dir = job.rtl ? 'rtl' : 'ltr';
    document.documentElement.lang = job.rtl ? 'he' : 'en';
    ReactDOM.createRoot(document.getElementById('root')!).render(<PrintDocument job={job} />);
    return undefined;
  })
  .catch((e) => invoke('print_job_ready', { error: String(e) }));

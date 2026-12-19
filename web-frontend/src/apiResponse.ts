const unavailable = 'Cannot reach the HUMORA API. Check that the backend is running.';

export async function requestJson(url:string, init:RequestInit, onUnauthorized:()=>void, download = false) {
  const method = init.method?.toUpperCase() ?? 'GET';
  const read = method === 'GET';
  for (let attempt=0; ; attempt++) {
    init.signal?.throwIfAborted();
    let response:Response;
    let body:string;
    try {
      response = await fetch(url,init);
      if (response.status === 401) onUnauthorized();
      if (download && response.ok) return await response.blob();
      body = (await response.text()).trim();
    } catch (error) {
      if (init.signal?.aborted || !(error instanceof TypeError)) throw error;
      if (!read || attempt) throw new Error(unavailable);
      await new Promise(resolve=>setTimeout(resolve,500));
      continue;
    }

    if (!body && response.ok && (method==='DELETE' || (response.status===204 && !read))) return null;
    let data;
    if (body) {
      try { data=JSON.parse(body); }
      catch { /* A proxy error page or interrupted body is not an API payload. */ }
    }
    if (response.ok && data != null) return data;
    if (read && !attempt && (response.status>=502 || (data==null && (response.ok || response.status===500)))) {
      await new Promise(resolve=>setTimeout(resolve,500));
      continue;
    }
    if (!response.ok && typeof data?.error==='string' && data.error) throw new Error(data.error);
    if (response.status===401) throw new Error('Please sign in again.');
    if (!body && response.status>=500) throw new Error(unavailable);
    if (!response.ok) throw new Error(`Request failed (HTTP ${response.status}).`);
    throw new Error(read ? 'The server returned an incomplete response. Please retry.' :
      'The server did not confirm the change. Check the latest data before trying again.');
  }
}

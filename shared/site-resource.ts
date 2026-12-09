export const SITE_URL_RUNTIME = String.raw`(() => {
  function srcset(value,map) {
    // A data URL's first comma is data, not a candidate separator. Whitespace
    // terminates its URL token just as it does in the HTML srcset algorithm.
    return value.replace(/(^|,\s*|\s+)([^\s,]+(?:,[^\s]+)?)(?=\s|$)/g,(all,before,url)=> {
      if(/^\d+(?:\.\d+)?[wx]$/.test(url))return all;
      if(!url.startsWith('data:')&&url.includes(','))return before+url.split(',').map(v=>v?map(v):v).join(',');
      return before+map(url);
    });
  }
  function css(value,map) {
    return value.replace(/url\(\s*(?:"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|([^\s)]*))\s*\)|(@import\s+)(?:"([^"]*)"|'([^']*)')/gi,(_all,dq,sq,raw,imp,idq,isq)=> {
      const url=dq??sq??raw??idq??isq;if(!url||url.startsWith('#')||url.includes('\\'))return _all;
      const mapped=JSON.stringify(map(url));return imp?imp+mapped:'url('+mapped+')';
    });
  }
  return {srcset,css};
})()`;

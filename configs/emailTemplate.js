const escapeHtml=value=>String(value??'').replace(/[&<>\"']/g,char=>({
  '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
}[char]))

export function emailTemplate({eyebrow='YOUR SHOWTIME UPDATE',title,greeting,content,action,footer='See you at the movies.'}){
  const safeTitle=escapeHtml(title)
  const safeGreeting=greeting?'<p style="margin:0 0 18px;color:#d9d5e2;font-size:16px">Hi '+escapeHtml(greeting)+',</p>':''
  const button=action?.url?'<tr><td style="padding:26px 0 8px"><a href="'+escapeHtml(action.url)+'" style="display:inline-block;padding:14px 22px;border-radius:999px;background:#ff3154;color:#fff;text-decoration:none;font-weight:700">'+escapeHtml(action.label||'Open ShowTime')+' &nbsp;→</a></td></tr>':''
  return '<!doctype html><html><body style="margin:0;background:#08090d;color:#fff;font-family:Arial,sans-serif">'+
  '<div style="display:none;max-height:0;overflow:hidden">A little update from ShowTime.</div>'+ 
  '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#08090d;padding:36px 12px"><tr><td align="center">'+
  '<table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#15131d;border:1px solid #332638;border-radius:22px;overflow:hidden">'+
  '<tr><td style="padding:24px 30px;border-bottom:1px solid #302431"><span style="font-size:24px;font-weight:800;letter-spacing:-1px">Show<span style="color:#ff3154">Time</span></span><span style="float:right;margin-top:7px;color:#f4bd73;font-size:11px;letter-spacing:2px">'+escapeHtml(eyebrow)+'</span></td></tr>'+ 
  '<tr><td style="padding:34px 30px 12px"><div style="height:3px;width:58px;background:#ff3154;border-radius:4px;margin-bottom:20px"></div><h1 style="margin:0 0 20px;font-size:30px;line-height:1.15;letter-spacing:-1px">'+safeTitle+'</h1>'+safeGreeting+'<div style="color:#d9d5e2;font-size:15px;line-height:1.75">'+content+'</div></td></tr>'+button+
  '<tr><td style="padding:20px 30px 30px;color:#aaa3b3;font-size:13px;line-height:1.6;border-top:1px solid #302431">Lights down. Good times ahead.<br>'+escapeHtml(footer)+'</td></tr></table>'+ 
  '<p style="color:#766f7d;font-size:11px;margin:18px">ShowTime · Your next great movie night</p></td></tr></table></body></html>'
}

export {escapeHtml}

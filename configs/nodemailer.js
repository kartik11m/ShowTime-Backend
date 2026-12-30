import nodemailer from 'nodemailer';

const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || "smtp-relay.brevo.com",
  port: 587,
  secure: false,
  requireTLS: true,
  connectionTimeout: 10000,
  greetingTimeout: 10000,
  socketTimeout: 20000,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

const sendEmail = async({to,subject,body,text}) =>{
    const missing=['SMTP_USER','SMTP_PASS','SENDER_EMAIL'].filter(key=>!process.env[key]?.trim())
    if(missing.length) throw new Error('Email is not configured. Add '+missing.join(', ')+' to the server environment.')
    if(typeof to!=='string'||!to.includes('@')) throw new Error('Email recipient is missing or invalid.')
    if(typeof subject!=='string'||!subject.trim()||typeof body!=='string'||!body.trim())
      throw new Error('Email subject and HTML body are required.')
    return transporter.sendMail({
        from: process.env.SENDER_EMAIL,
        to,
        subject,
        html: body,
        text: text || body.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim(),
    })
}

export default sendEmail;

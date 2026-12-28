import {randomUUID} from 'node:crypto'

import {films,words} from './gameBank.js'
import {classics,setupClassic,moveClassic} from './classics.js'

function shuffle(list){
 const a=[...list]
 for(let i=a.length-1;i>0;i--){
   const j=Math.floor(Math.random()*(i+1))
   ;[a[i],a[j]]=[a[j],a[i]]
 }
 return a
}
function puzzle(mode,level,game){
 if(!['trivia','emoji','year','shuffle','draw'].includes(mode)) return
 const pool=films[level]
 let choices=pool.map(([title])=>title)
 if(mode==='draw') choices=words[level]
 if(mode==='shuffle') choices=choices.filter(name=>name.length>3)
 if(mode==='year'){
   choices=[]
   pool.forEach(([title,,year],i)=>{
     for(const [other,,release] of pool.slice(i+1)){
       const gap=Math.abs(year-release)
       if(level==='Easy'?gap>=10:level==='Medium'?gap>=3&&gap<=9:gap>=1&&gap<=2)
         choices.push(title+'|'+other)
     }
   })
 }
 const bucket=mode+'-'+level
 const history={...game?.history}
 let seen=history[bucket]||[]
 let available=choices.filter(item=>!seen.includes(item))
 if(!available.length){
   available=choices.filter(item=>item!==seen.at(-1))
   seen=[]
 }
 const pick=shuffle(available).sort((a,b)=>Number(a===game?.answer)-Number(b===game?.answer))[0]
 history[bucket]=[...seen,pick]
 const base={history,level,answer:pick}
 if(mode==='draw') return {...base,question:'Guess the sketch'}
 if(mode==='year'){
   const pair=shuffle(pick.split('|').map(name=>pool.find(f=>f[0]===name)))
   return {...base,question:'Which film premiered first?',options:pair.map(f=>f[0]),
     answer:pair[0][2]<pair[1][2]?pair[0][0]:pair[1][0],fact:pair.map(f=>f[0]+' · '+f[2]).join(' / ')}
 }
 const film=pool.find(f=>f[0]===pick)
 if(mode==='trivia'){
   const others=shuffle(pool.filter(f=>f!==film)).slice(0,3)
   return {...base,question:film[3],options:shuffle([pick,...others.map(f=>f[0])])}
 }
 if(mode==='emoji') return {...base,question:film[1]}
 const letters=pick.toUpperCase().replaceAll(' ','')
 let scrambled=shuffle(letters).join('')
 if(scrambled===letters) scrambled=letters.slice(1)+letters[0]
 return {...base,question:scrambled}
}

export function publicGame(game,key){
 if(!game) return null
 const {answer,fact,attempts,points,history,hands,...visible}=game
 const done=game.done || (!game.players && Date.now()>=game.deadline)
 return {...visible,done,hands:done?hands:undefined,choice:hands?.[key],answer:done||key===game.artist?answer:undefined,fact:done?fact:undefined,
  tries:attempts[key]||0,earned:points[key]||0,points:done?points:undefined}
}
const normalize=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'').replace(/^the/,'').replace(/^threeidiots$/,'3idiots')
export function play(game,body,key,keys,host){
 const {action,mode,value}=body
 const now=Date.now()
 if((body.id??null)!==(game?.id??null)) return 'Round changed. Try again.'
 const live=game && !game.done && (game.players || now<game.deadline)
 if(action==='start' || action==='reset'){
   if(!host || live) return 'Only the host can start between rounds.'
   if(action==='reset') return null
   const fresh=!game||game.winners?.length
   const target=(fresh?body.target:game.target)??500
   if(![300,500,1000].includes(target)) return 'Invalid winning score.'
   const level=body.level??game?.level??'Easy'
   if(!['Easy','Medium','Hard'].includes(level)) return 'Invalid difficulty.'
   const classic=classics.includes(mode)
   const prompt=classic?setupClassic(mode,body.players,keys,body.gridSize??3):puzzle(mode,level,game)
   if(typeof prompt==='string') return prompt
   if(!prompt) return 'Unknown game.'
   const draw=mode==='draw'
   if(draw && keys.length<2) return 'Invite a friend to draw together.'
   const turn=game?.turn||0
   return {history:game?.history,...prompt,id:randomUUID(),mode,level,target,number:fresh?1:game.number+1,scores:fresh?{}:game.scores,
    deadline:classic?null:now+(draw?75000:30000),turn:turn+Number(draw),artist:draw?keys[turn%keys.length]:null,
    strokes:[],points:{},attempts:{}}
 }
 if(!live) return 'Round over.'
 if(action==='reveal' && host) game.done=true
 else if(game.players) return moveClassic(game,body,key)
 else if(action==='guess' && key!==game.artist){
   const limit=game.options?1:20
   if(typeof value!=='string'||!value.trim()||value.length>80||game.points[key]||game.attempts[key]>=limit||
      (game.options&&!game.options.includes(value))) return 'Invalid guess.'
   game.attempts[key]=(game.attempts[key]||0)+1
   if(normalize(value)===normalize(game.answer)){
     const award=(k,n)=>{
       game.points[k]=(game.points[k]||0)+n
       game.scores[k]=(game.scores[k]||0)+n
     }
     award(key,100+Math.ceil((game.deadline-now)/1000))
     if(game.artist) award(game.artist,50)
     const finishers=keys.filter(k=>game.scores[k]>=(game.target??500))
     if(finishers.length){
       const best=Math.max(...finishers.map(k=>game.scores[k]))
       game.winners=finishers.filter(k=>game.scores[k]===best)
       game.done=true
       return game
     }
   }
   game.done=keys.every(k=>k===game.artist||game.points[k]||game.attempts[k]>=limit)
 }else if(key===game.artist && action==='undo') game.strokes.pop()
 else if(key===game.artist && action==='clear') game.strokes=[]
 else if(key===game.artist && action==='stroke' && game.strokes.length<100 &&
   Number.isInteger(value?.color)&&value.color>=0&&value.color<5&&
   Array.isArray(value.path)&&value.path.length>=4&&value.path.length<=800&&value.path.length%2===0&&
   value.path.every(n=>Number.isInteger(n)&&n>=0&&n<=800)){
   game.strokes.push({color:value.color,path:value.path})
 }else return 'Action unavailable. Clear the board if full.'
 return game
}

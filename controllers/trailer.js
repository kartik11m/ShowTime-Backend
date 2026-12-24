import axios from 'axios'
import Movie from '../models/Movie.js'

// The homepage sample films are not necessarily in the local database.
const samples=new Set(['324544','1232546','552524','668489','950387','575265','986056'])
const cache=new Map()
const pending=new Map()

export function selectTrailer(videos){
  const score=v=> (v.official?4:0) + (/official trailer/i.test(v.name)?2:0) + (v.iso_639_1==='en'?1:0)
  const trailers=videos.filter(v=>v.site==='YouTube' && v.type==='Trailer' &&
    typeof v.key==='string' && /^[\w-]{11}$/.test(v.key))
  trailers.sort((a,b)=>score(b)-score(a) || Date.parse(b.published_at)-Date.parse(a.published_at))
  return trailers[0]?.key ?? null
}

async function lookup(id,language){
  const options={
    headers:{Authorization:'Bearer '+process.env.TMDB_API_KEY},
    params:{include_video_language:[...new Set(['en',language || 'en','null'])].join(',')},
    timeout:3500,maxRedirects:0
  }
  const path='/3/movie/'+id+'/videos'
  // Some networks time out on one TMDB domain. Keep both attempts within the dialog timeout.
  const {data}=await axios.get('https://api.tmdb.org'+path,options).catch(error=>{
    const status=error.response?.status
    if(status && status<500) throw error
    return axios.get('https://api.themoviedb.org'+path,options)
  })
  const key=selectTrailer(data.results)
  if(cache.size>=500) cache.delete(cache.keys().next().value)
  cache.set(id,{key,expires:Date.now()+(key?21600000:600000)})
  return key
}

export function trailerKey(id,language){
  const cached=cache.get(id)
  if(cached?.expires>Date.now()) return cached.key
  if(!pending.has(id)) pending.set(id,lookup(id,language).finally(()=>pending.delete(id)))
  return pending.get(id)
}

export async function getTrailer(req,res){
  const id=req.params.movieId
  try {
    if(!/^\d{1,10}$/.test(id)) return res.status(404).json({message:'Unknown movie'})
    const movie=samples.has(id)?{}:await Movie.findById(id).select('original_language').lean()
    if(!movie) return res.status(404).json({message:'Unknown movie'})
    res.json({key:await trailerKey(id,movie.original_language)})
  } catch {
    res.status(503).json({message:'Trailer service unavailable'})
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import axios from 'axios'
import {selectTrailer,getTrailer} from './controllers/trailer.js'

test('prefer official trailers and exclude teasers, invalid keys and other providers',()=>{
  const video={site:'YouTube',type:'Trailer',key:'abcdefghijk'}
  const rejected=[{...video,type:'Teaser'},{...video,key:'invalid'},{...video,site:'Vimeo'}]
  assert.equal(selectTrailer(rejected),null)
  assert.equal(selectTrailer([...rejected,video,{...video,key:'_123456789-',official:true}]),'_123456789-')
})

test('lookups use the requested film ID and cache separately, including absent trailers',async t=>{
  const calls=[]
  t.mock.method(axios,'get',async url=>{
    calls.push(url)
    return {data:{results:url.includes('324544')?[{site:'YouTube',type:'Trailer',key:'abcdefghijk'}]:[]}}
  })
  const request=async movieId=>{
    let result
    await getTrailer({params:{movieId}},{json:data=>{result=data.key}})
    return result
  }
  assert.deepEqual(await Promise.all(['324544','324544','552524'].map(request)),['abcdefghijk','abcdefghijk',null])
  assert.equal(await request('552524'),null)
  assert.deepEqual(calls,['https://api.tmdb.org/3/movie/324544/videos','https://api.tmdb.org/3/movie/552524/videos'])
})

test('a network timeout retries the same movie on the second TMDB host',async t=>{
  const calls=[]
  t.mock.method(axios,'get',async url=>{
    calls.push(url)
    if(calls.length===1) throw new Error('timeout')
    return {data:{results:[{site:'YouTube',type:'Trailer',key:'abcdefghijk'}]}}
  })
  await getTrailer({params:{movieId:'986056'}},{json:data=>assert.equal(data.key,'abcdefghijk')})
  assert.deepEqual(calls,['https://api.tmdb.org/3/movie/986056/videos','https://api.themoviedb.org/3/movie/986056/videos'])
})

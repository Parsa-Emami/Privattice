import {inspectCandidate} from './verify-release.mjs';

try{
 if(process.argv.length!==5)throw Error('Usage: node scripts/inspect-release-candidate.mjs /package-dir expected-commit expected-tree');
 const result=await inspectCandidate(...process.argv.slice(2));
 console.log(JSON.stringify(result));
}catch(error){
 console.error('CANDIDATE_INSPECTION_FAILED: '+(error.code??error.message));
 process.exitCode=1;
}
